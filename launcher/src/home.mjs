import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { legacyVersion, migrateConfig } from './migrate.mjs'
import { parse, parseDocument, stringify } from 'yaml'
import { bundleReceipt, dependencyFields, ifMissing, lockName, manifestName, readJson, releasePath, stat, writeJson, yarn, yarnRc } from './yarn.mjs'

const previousConfig = 'satori.yml'
const configName = 'satoriapp.yml'
const migrationMarker = '.satori-migrate'
const migrationPaused = '.satori-migration-paused'
const legacyReceipt = '.satori-preset.json'
const backupReceipt = '.launcher-receipt.json'
const installedPaths = [manifestName, lockName, yarnRc, '.yarn', 'node_modules', bundleReceipt]
const journalPath = (home) => `${home}.launcher-pending.json`
const readOptionalJson = (path) => ifMissing(readJson(path))
const copyTree = (from, to) => cp(from, to, { recursive: true, verbatimSymlinks: true })
const makeStage = (home) => mkdtemp(`${home}.launcher-stage-`)

function topLevel(path) {
  if (typeof path !== 'string' || !path || /[\\/:]/.test(path) || path === '.' || path === '..' || path === backupReceipt) {
    throw new Error(`Invalid project transaction path: ${path}`)
  }
  return path
}

function adjacent(home, path, role) {
  if (!path.startsWith(`${home}.launcher-${role}-`) || dirname(path) !== dirname(home)) throw new Error(`Invalid ${role} directory: ${path}`)
  return path
}

export async function recoverProject(home) {
  const pending = journalPath(home)
  const plan = await readOptionalJson(pending)
  if (!plan) return
  const backup = adjacent(home, plan.backup, 'backup')
  const stage = adjacent(home, plan.stage, 'stage')
  for (const { path: name, had, put } of plan.paths.toReversed()) {
    const path = topLevel(name)
    const previous = join(backup, path)
    const current = join(home, path)
    if (await stat(previous)) {
      await rm(current, { recursive: true, force: true })
      await rename(previous, current)
    } else if (!had && put && !await stat(join(stage, path))) {
      await rm(current, { recursive: true, force: true })
    }
  }
  await rm(pending)
  await rm(backup, { recursive: true, force: true })
  await rm(stage, { recursive: true, force: true })
}

async function publishChanges(home, stage, paths, kind) {
  const backup = await mkdtemp(`${home}.launcher-backup-`)
  const draft = join(backup, backupReceipt)
  const pending = journalPath(home)
  try {
    const plan = { kind, at: Date.now(), stage, backup, paths: [] }
    for (const name of new Set(paths)) {
      const path = topLevel(name)
      plan.paths.push({ path, had: !!await stat(join(home, path)), put: !!await stat(join(stage, path)) })
    }
    await writeJson(draft, plan)
    await rename(draft, pending)
    for (const { path, had, put } of plan.paths) {
      if (had) await rename(join(home, path), join(backup, path))
      if (put) await rename(join(stage, path), join(home, path))
    }
    await rename(pending, draft)
  } catch (error) {
    try {
      await recoverProject(home)
      await rm(backup, { recursive: true, force: true })
    } catch (rollback) {
      throw new AggregateError([error, rollback], `Could not restore ${home}; previous files are at ${backup}`)
    }
    throw error
  }
  return backup
}

async function staged(home, action) {
  const stage = await makeStage(home)
  try {
    return await action(stage)
  } finally {
    if (!await stat(journalPath(home))) await rm(stage, { recursive: true, force: true })
  }
}

export async function createProject(home, bundle) {
  if ((await readOptionalJson(join(bundle, bundleReceipt)))?.version !== 1) {
    throw new Error(`No supported offline project Bundle at ${bundle}`)
  }
  await staged(home, async (stage) => {
    await copyTree(bundle, stage)
    await yarn(stage, ['install', '--immutable', '--immutable-cache'], { offline: true })
    // An existing non-empty Home, even if damaged, is never initialized anew.
    await ifMissing(rmdir(home))
    await rename(stage, home)
  })
}

export async function projectStatus(home) {
  if (await stat(join(home, migrationPaused))) return 'paused'
  if (await stat(join(home, legacyReceipt))) return 'legacy'
  if (await stat(join(home, manifestName))) {
    if (!await stat(join(home, 'cordis.yml')) && await stat(join(home, previousConfig))
      && await stat(join(home, bundleReceipt))) return 'legacy'
    return 'existing'
  }
  return (await ifMissing(readdir(home)))?.length ? 'existing' : 'empty'
}

function declaration(manifest, name) {
  return dependencyFields.find((field) => Object.hasOwn(manifest[field] ?? {}, name))
}

function dropBundledResolution(manifest, receipt, name) {
  for (const [descriptor, spec] of Object.entries(receipt?.resolutions ?? {})) {
    if (descriptor !== name && !descriptor.startsWith(`${name}@`)) continue
    if (manifest.resolutions?.[descriptor] !== spec) continue
    delete manifest.resolutions[descriptor]
    delete receipt.resolutions[descriptor]
  }
}

async function copyInstallInputs(home, stage) {
  for (const name of installedPaths) {
    if (name !== 'node_modules' && await stat(join(home, name))) {
      await copyTree(join(home, name), join(stage, name))
    }
  }
}

async function stageLocalInputs(home, stage) {
  const manifest = await readJson(join(stage, manifestName))
  const lock = await readLock(join(stage, lockName))
  const rc = parse(await ifMissing(readFile(join(stage, yarnRc), 'utf8')) ?? '') ?? {}
  const roots = new Set(['.env.yarn'])
  const addPath = (name) => {
    if (!name || isAbsolute(name)) return
    const path = relative(stage, join(stage, name))
    if (!path || path === '..' || path.startsWith(`..${sep}`)) return
    roots.add(path.split(sep)[0])
  }
  const addSpec = (spec) => {
    const local = /(?:^|@)(?:file|portal|link):([^#]+?)(?:::|$)/.exec(spec)
    if (local) addPath(decodeURIComponent(local[1]))
    else if (spec.includes('patch:')) {
      for (const path of spec.split('#')[1]?.split('::')[0].split('&') ?? []) addPath(path.replace(/^optional!/, ''))
    }
  }
  for (const field of [...dependencyFields, 'resolutions']) {
    for (const spec of Object.values(manifest[field] ?? {})) addSpec(spec)
  }
  for (const entry of Object.values(lock)) {
    if (entry?.resolution) addSpec(entry.resolution)
  }
  for (const name of rc.injectEnvironmentFiles ?? []) addPath(name.replace(/\?$/, ''))
  const workspaces = manifest.workspaces?.packages ?? manifest.workspaces ?? []
  for (const pattern of workspaces) addPath(pattern.split(/[?*[{]/)[0])
  for (const name of roots) {
    const dest = join(stage, name)
    if (await stat(dest)) continue
    const source = await ifMissing(realpath(join(home, name)))
    if (!source) continue
    if ((await stat(source)).isDirectory()) await symlink(source, dest, 'junction')
    else await cp(source, dest)
  }
  // Yarn's build state applies to the old node_modules. The stage installs
  // from scratch and must run any lifecycle scripts for the new dependency tree.
  await rm(join(stage, '.yarn/install-state.gz'), { force: true })
}

function lockEntries(lock) {
  const entries = new Map()
  for (const [descriptors, resolution] of Object.entries(lock)) {
    for (const descriptor of descriptors.split(', ')) entries.set(descriptor, resolution)
  }
  return entries
}

async function readLock(path) {
  const lock = parse(await ifMissing(readFile(path, 'utf8')) ?? '')
  return lock && typeof lock === 'object' ? lock : {}
}

async function mergeLegacyLock(home, stage) {
  const current = await readLock(join(home, lockName))
  const shipped = await readLock(join(stage, lockName))
  const merged = lockEntries(shipped)
  for (const [descriptor, resolution] of lockEntries(current)) {
    // Official locators changed from archived directories to actual packages.
    // Retain unrelated custom package resolutions and their exact checksums.
    if (!merged.has(descriptor) || (resolution?.resolution?.includes('@npm:') && merged.get(descriptor)?.resolution?.includes('@npm:'))) {
      merged.set(descriptor, resolution)
    }
  }
  await writeFile(join(stage, lockName), stringify(Object.fromEntries(merged)))
}

export async function migrateProject(home, bundle, { offline = true } = {}) {
  const preset = await readOptionalJson(join(home, legacyReceipt))
  const legacy = preset ?? await readJson(join(home, bundleReceipt))
  const original = await readJson(join(home, manifestName))
  const config = join(home, previousConfig)
  if (!await stat(config)) throw new Error(`Restore the legacy project's configuration before migrating: ${config}`)
  if (await stat(join(home, configName)) || await stat(join(home, 'cordis.yml')))
    throw new Error('Migration would overwrite an existing Cordis project. Keep the intended configuration before retrying.')
  return staged(home, async (stage) => {
    await copyTree(bundle, stage)
    const receipt = await readJson(join(stage, bundleReceipt))
    const defaults = await readJson(join(stage, manifestName))
    const manifest = {
      ...defaults, ...original,
      type: defaults.type, packageManager: defaults.packageManager,
      scripts: { ...defaults.scripts, ...original.scripts },
      resolutions: { ...defaults.resolutions },
    }
    if (manifest.main === 'index.js') delete manifest.main
    if (manifest.scripts.start === 'node index.js') manifest.scripts.start = defaults.scripts.start
    if (original.files) {
      const oldFiles = ['index.js', 'initialize.js', 'migrate.js', 'schema.js', previousConfig]
      manifest.files = [...new Set([...original.files.filter(name => !oldFiles.includes(name)), 'cordis.yml', configName])]
    }
    // The previous JS template recorded its managed package versions by
    // descriptor, rather than the root map used by the older offline preset.
    const managed = (name, spec) => preset ? legacy.roots?.[name] === spec
      : !!legacy.resolutions?.[`${name}@npm:${spec}`]
    const removed = new Set(legacy.removed)
    const supplied = preset ? Object.keys(legacy.roots ?? {})
      : Object.keys(legacy.resolutions).map(key => key.split('@npm:')[0])
    for (const name of supplied) {
      if (!declaration(original, name)) removed.add(name)
    }
    const user = new Map()
    for (const field of dependencyFields) {
      for (const [name, spec] of Object.entries(original[field] ?? {})) {
        if (field === 'dependencies' && managed(name, spec)) {
          // A dependency now supplied through a group may still be used independently.
          if (!preset && !defaults.dependencies?.[name] && receipt.resolutions[`${name}@npm:${spec}`])
            defaults.dependencies[name] = spec
          continue
        }
        user.set(name, field)
        if (defaults[field]?.[name] !== spec) dropBundledResolution(manifest, receipt, name)
      }
    }
    for (const field of dependencyFields) {
      const next = { ...defaults[field] }
      for (const name of Object.keys(next)) {
        if (removed.has(name) || (user.has(name) && user.get(name) !== field)) delete next[name]
      }
      for (const [name, spec] of Object.entries(original[field] ?? {})) {
        if (field !== 'dependencies' || !managed(name, spec)) next[name] = spec
      }
      if (Object.keys(next).length) manifest[field] = next
      else delete manifest[field]
    }
    for (const [descriptor, spec] of Object.entries(original.resolutions ?? {})) {
      // Legacy custom archives may still depend on an old synthetic selector.
      if (legacy.resolutions?.[descriptor] !== spec || /@0\.0\.0-satori\.h[a-f0-9]{64}$/.test(descriptor)) {
        delete receipt.resolutions[descriptor]
        manifest.resolutions[descriptor] = spec
      }
    }
    if (await stat(join(home, '.yarn'))) {
      await cp(join(home, '.yarn'), join(stage, '.yarn'), { recursive: true, force: false, verbatimSymlinks: true })
    }
    if (await stat(join(home, yarnRc))) {
      const oldRc = parse(await readFile(join(home, yarnRc), 'utf8')) ?? {}
      const newRc = parse(await readFile(join(stage, yarnRc), 'utf8')) ?? {}
      await writeFile(join(stage, yarnRc), stringify({ ...oldRc, ...newRc, packageExtensions: { ...oldRc.packageExtensions, ...newRc.packageExtensions } }))
    }
    const path = join(stage, 'cordis.yml')
    const root = parseDocument(await readFile(path, 'utf8'))
    const source = await readFile(config, 'utf8')
    const migrated = migrateConfig(source, root, { version: await legacyVersion(home) })
    await writeFile(path, root.toString())
    await rm(join(stage, configName), { force: true })
    await writeFile(join(stage, configName), migrated, { mode: 0o600 })
    const files = await readdir(stage)
    await writeJson(join(stage, manifestName), manifest)
    await writeJson(join(stage, bundleReceipt), receipt)
    await mergeLegacyLock(home, stage)
    await stageLocalInputs(home, stage)
    await yarn(stage, ['install'], { offline })
    return publishChanges(home, stage, [...files, 'node_modules', previousConfig, migrationMarker, legacyReceipt, migrationPaused], 'migration')
  })
}

export async function repairProject(home, bundle, { offline = true } = {}) {
  return staged(home, async (stage) => {
    await copyInstallInputs(home, stage)
    const manifest = await readJson(join(stage, manifestName))
    const release = releasePath(manifest.packageManager)
    // Patches are named by purpose, not by digest. A newer Bundle can ship
    // different bytes under the same name; retain the project's locked patch.
    if (await stat(join(bundle, release))) {
      for (const folder of ['cache', 'patches', 'releases', 'satori-packages']) {
        const source = join(bundle, '.yarn', folder)
        if (await stat(source)) await cp(source, join(stage, '.yarn', folder), { recursive: true, force: folder !== 'patches' })
      }
    }
    await stageLocalInputs(home, stage)
    await yarn(stage, ['install', '--immutable'], { offline })
    return publishChanges(home, stage, ['.yarn', 'node_modules'], 'repair')
  })
}

export async function updatePackage(home, name, selector) {
  if (!selector || !/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i.test(name)) {
    throw new Error('Specify one declared dependency and its new npm version, range or tag.')
  }
  return staged(home, async (stage) => {
    await copyInstallInputs(home, stage)
    const manifest = await readJson(join(stage, manifestName))
    const field = declaration(manifest, name)
    if (!field) throw new Error(`${name} is not a direct project dependency`)
    const receipt = await readOptionalJson(join(stage, bundleReceipt))
    if (receipt) {
      dropBundledResolution(manifest, receipt, name)
      await writeJson(join(stage, bundleReceipt), receipt)
    }
    manifest[field][name] = selector
    await writeJson(join(stage, manifestName), manifest)
    const lock = lockEntries(await readLock(join(stage, lockName)))
    lock.delete(`${name}@${selector}`)
    lock.delete(`${name}@npm:${selector}`)
    await writeFile(join(stage, lockName), stringify(Object.fromEntries(lock)))
    await stageLocalInputs(home, stage)
    await yarn(stage, ['install'])
    return publishChanges(home, stage, receipt ? installedPaths : installedPaths.slice(0, -1), 'update')
  })
}

export async function lastBackup(home) {
  const prefix = `${basename(home)}.launcher-backup-`
  let newest
  for (const name of await readdir(dirname(home))) {
    if (!name.startsWith(prefix)) continue
    const backup = join(dirname(home), name)
    const plan = await readOptionalJson(join(backup, backupReceipt))
    if (plan && (!newest || newest.plan.at < plan.at)) newest = { backup, plan }
  }
  return newest
}

export async function restoreProject(home, { backup, plan }) {
  adjacent(home, backup, 'backup')
  return staged(home, async (stage) => {
    const paths = []
    for (const { path: name, had } of plan.paths) {
      const path = topLevel(name)
      if (had) await copyTree(join(backup, path), join(stage, path))
      paths.push(path)
    }
    if (plan.kind === 'migration') {
      await writeFile(join(stage, migrationPaused), '')
      paths.push(migrationPaused)
    }
    await publishChanges(home, stage, paths, 'restore')
    return plan.kind === 'migration'
  })
}

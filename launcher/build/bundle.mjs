import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { parse, stringify } from 'yaml'
import { collectLocal, inside, packPackage } from './packages.mjs'
import { bundleReceipt, ifMissing, lockName, manifestName, readJson, releasePath, stat, writeJson, yarn, yarnRc } from '../src/yarn.mjs'

const localProtocol = /(?:^|@)(?:workspace|portal|link|file):/
const projectState = /^(?:node_modules|tests?|out|data|media|\.git|\.vite|\.pnp\..*|\.satori(?:[.-].*)?)$/
const projectData = /^(?:data|media|.*\.(?:db|sqlite\d*|wal|shm)(?:-(?:wal|shm|journal))?|satori\.yml\.preset-v\d+)$/i
const yarnState = /^(?:releases|install-state\.gz|build-state\.yml|unplugged|global|sdks)$/

/** @param {{project: string, output: string, platform?: string, arch?: string, offline?: boolean}} options */
export async function buildBundle({ project, output, platform = process.platform, arch = process.arch, offline = false }) {
  project = await realpath(project)
  const parent = dirname(project)
  const root = (await ifMissing(readJson(join(parent, manifestName))))?.workspaces ? parent : project
  await mkdir(dirname(output), { recursive: true })
  output = join(await realpath(dirname(output)), basename(output))
  if (inside(output, root) || inside(project, output) || inside(join(root, 'node_modules'), output)) {
    throw new Error(`Cannot build a project Bundle at ${output}`)
  }
  const existing = await stat(output)
  if (existing && (!existing.isDirectory() || ((await readdir(output)).length && !await stat(join(output, bundleReceipt))))) {
    throw new Error(`Refusing to replace a non-Bundle directory: ${output}`)
  }
  const rootManifest = await readJson(join(root, manifestName))
  const rootResolutions = Object.entries(rootManifest.resolutions ?? {})
  const packed = new Map(rootResolutions.filter(([, spec]) => spec.startsWith('file:./.yarn/satori-packages/')))
  const { linked, selectors, names, projectManifest } = await collectLocal(project, root, packed)
  projectManifest.packageManager ??= rootManifest.packageManager
  const release = join(root, releasePath(projectManifest.packageManager))
  const work = await mkdtemp(join(dirname(output), '.satori-bundle-'))
  const bundle = join(work, 'bundle')
  const previous = join(work, 'previous')
  let retainedBackup = false
  try {
    await cp(project, bundle, { recursive: true, filter: async (path) => {
      const parts = relative(project, path).split(sep)
      const [top, child] = parts
      if (top && projectManifest.files && ![manifestName, lockName, yarnRc, '.yarn'].includes(top)
        && !projectManifest.files.includes(top)) return false
      if (projectState.test(top) || parts.some((name) => projectData.test(name))
        || (top === 'im' && child === 'assets')
        || (top === '.yarn' && yarnState.test(child ?? ''))) return false
      if ((await stat(path)).isSymbolicLink()) throw new Error(`Bundle project file must not link to a build-machine path: ${path}`)
      return true
    } })
    const workspaceYarn = join(root, '.yarn')
    const addSupport = async (name) => {
      const source = join(workspaceYarn, name)
      if (root !== project && await stat(source)) {
        await cp(source, join(bundle, '.yarn', name), { recursive: true, force: false })
      }
    }
    await addSupport('patches')
    const rootRc = parse(await ifMissing(readFile(join(root, yarnRc), 'utf8')) ?? '') ?? {}
    const projectRc = parse(await ifMissing(readFile(join(project, yarnRc), 'utf8')) ?? '') ?? {}
    delete projectRc.yarnPath
    const extensions = Object.entries(rootRc.packageExtensions ?? {}).filter(([key]) => names.has(key.slice(0, key.lastIndexOf('@'))))
    await writeFile(join(bundle, yarnRc), stringify({
      ...(rootRc.compressionLevel === undefined ? {} : { compressionLevel: rootRc.compressionLevel }),
      ...projectRc,
      packageExtensions: { ...Object.fromEntries(extensions), ...projectRc.packageExtensions },
      nodeLinker: 'node-modules',
      enableGlobalCache: false,
      supportedArchitectures: {
        os: [...new Set([platform === 'mas' ? 'darwin' : platform, process.platform])],
        cpu: [...new Set([...(arch === 'universal' ? ['arm64', 'x64'] : [arch]), process.arch])],
        libc: platform === 'linux' ? ['glibc', 'musl'] : ['current'],
      },
    }))
    const resolutions = Object.fromEntries(rootResolutions.filter(([name, spec]) =>
      spec.startsWith('patch:') || (names.has(name) && spec.startsWith('npm:'))))
    Object.assign(resolutions, projectManifest.resolutions)
    const archives = new Map()
    await mkdir(join(bundle, '.yarn/satori-packages'), { recursive: true })
    for (const [name, spec] of packed) {
      if (!names.has(name)) continue
      const path = spec.slice('file:'.length)
      await cp(join(root, path), join(bundle, path))
      archives.set(name, spec)
    }
    let index = 0
    for (const [name, entry] of linked) {
      if (inside(entry.source, output)) throw new Error(`Cannot build a Bundle inside ${entry.source}`)
      archives.set(name, await packPackage(entry, join(work, String(index++)), bundle, release))
    }
    const managed = Object.fromEntries([...selectors].map(([descriptor, name]) => [descriptor, archives.get(name)]))
    Object.assign(resolutions, managed)
    for (const [name, spec] of Object.entries(resolutions)) {
      if (localProtocol.test(spec) && !spec.startsWith('file:./')) throw new Error(`Non-portable resolution ${name}: ${spec}`)
    }
    projectManifest.resolutions = resolutions
    await writeJson(join(bundle, manifestName), projectManifest)
    if (!await stat(join(bundle, 'cordis.yml'))) throw new Error('Missing Cordis project entry: cordis.yml')
    // Start with the selected npm versions in the workspace lock, but not any
    // workspace/portal locators. Yarn writes a new project-specific graph/cache.
    if (!await stat(join(bundle, lockName))) {
      const workspaceLock = parse(await ifMissing(readFile(join(root, lockName), 'utf8')) ?? '') ?? {}
      const registry = Object.fromEntries(Object.entries(workspaceLock).filter(([key, value]) =>
        !localProtocol.test(value?.resolution ?? '') && !key.split(', ').some((descriptor) => localProtocol.test(descriptor))))
      await writeFile(join(bundle, lockName), stringify(registry))
    }
    await yarn(bundle, ['install', '--mode=skip-build'], { release, build: true, offline })
    await rm(join(bundle, 'node_modules'), { recursive: true, force: true })
    await rm(join(bundle, '.yarn/install-state.gz'), { force: true })
    await writeJson(join(bundle, bundleReceipt), { version: 1, resolutions: managed })
    if (existing) await rename(output, previous)
    try {
      await rename(bundle, output)
    } catch (error) {
      if (existing) {
        try { await rename(previous, output) } catch (rollback) {
          retainedBackup = true
          throw new AggregateError([error, rollback], `Previous Bundle retained at ${previous}`)
        }
      }
      throw error
    }
  } finally {
    if (!retainedBackup) await rm(work, { recursive: true, force: true })
  }
  return release
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    project: { type: 'string', default: 'boilerplate' },
    output: { type: 'string' },
    platform: { type: 'string' },
    arch: { type: 'string' },
    offline: { type: 'boolean' },
  } })
  if (!values.output) throw new Error('Usage: node launcher/build/bundle.mjs [--project boilerplate] --output <path> [--platform <os>] [--arch <architecture>] [--offline]')
  await buildBundle({ ...values, project: resolve(values.project), output: resolve(values.output) })
}

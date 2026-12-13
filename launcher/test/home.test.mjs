import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { buildBundle } from '../build/bundle.mjs'
import { createProject, lastBackup, migrateProject, projectStatus, recoverProject, repairProject, restoreProject, startProject, updatePackage } from '../src/home.mjs'
import { manifestName, readJson, releasePath, writeJson, yarn } from '../src/yarn.mjs'

const manager = 'yarn@4.4.0'
const fixtureRoot = new URL('../../', import.meta.url)

const importFrom = (project, name) => execFileSync(process.execPath, ['--input-type=module', '-e',
  `console.log((await import(${JSON.stringify(name)})).default)`], { cwd: project, encoding: 'utf8' }).trim()

async function file(path, data) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, data)
}

async function packageAt(path, manifest, entry) {
  await mkdir(path, { recursive: true })
  await writeJson(join(path, manifestName), { version: '1.0.0', type: 'module', main: 'index.js', ...manifest })
  await file(join(path, manifest.main ?? 'index.js'), entry)
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'satori-launcher-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repo = join(root, 'checkout')
  const project = join(repo, 'boilerplate')
  const bundle = join(root, 'distribution')
  await mkdir(repo)
  await writeJson(join(repo, manifestName), { packageManager: manager, private: true, workspaces: ['boilerplate', 'packages/*'] })
  await file(join(repo, 'yarn.lock'), '')
  const release = releasePath(manager)
  await mkdir(dirname(join(repo, release)), { recursive: true })
  await cp(new URL(release.replaceAll('\\', '/'), fixtureRoot), join(repo, release))
  const feature = join(repo, 'packages/feature')
  const internal = join(repo, 'packages/internal')
  await packageAt(internal, { name: 'fixture-internal', main: 'src/index.ts' }, 'const value: string = "internal"; export default value')
  await packageAt(feature, { name: 'fixture-feature', main: 'src/index.ts', dependencies: { 'fixture-internal': 'workspace:*' } },
    'import internal from "fixture-internal"; import value from "../dist/value.js"; import label from "./label.ts"; export default `${label}:${internal}:${value}`')
  await file(join(feature, 'src/label.ts'), 'export default "compiled"')
  await file(join(feature, 'dist/value.js'), 'export default "production"')
  await file(join(feature, 'ui/index.ts'), 'throw new Error("development UI must never execute")')
  await mkdir(join(repo, 'node_modules'))
  await symlink(feature, join(repo, 'node_modules/fixture-feature'), 'junction')
  await symlink(internal, join(repo, 'node_modules/fixture-internal'), 'junction')
  await packageAt(project, { name: 'fixture-project', dependencies: { 'fixture-feature': 'workspace:*' } },
    'import feature from "fixture-feature"; export const start = ({ home }) => `${home}:${feature}`')
  await file(join(project, 'satori.yml'), 'defaults: true\n')
  await file(join(project, 'support.js'), 'export default 3')
  await file(join(project, 'live.sqlite-wal'), 'local database journal')
  await file(join(project, 'media/avatar.jpg'), 'local media')
  await buildBundle({ project, output: bundle, offline: true })
  await rm(repo, { recursive: true })
  return { bundle, home: join(root, 'project') }
}

test('publishes an offline Yarn install, starts it without the source workspace, and repairs it explicitly', { timeout: 20_000 }, async (t) => {
  const { bundle, home } = await setup(t)
  await mkdir(home)
  await createProject(home, bundle)
  const state = join(home, 'node_modules/.yarn-state.yml')
  const installed = await stat(state)
  assert.equal(await startProject(home, home), `${home}:compiled:internal:production`)
  assert.equal(await startProject(home, home), `${home}:compiled:internal:production`)
  assert.equal((await stat(state)).ino, installed.ino)
  assert.equal((await stat(state)).mtimeMs, installed.mtimeMs)
  assert.equal(await readFile(join(home, 'support.js'), 'utf8'), 'export default 3')
  await assert.rejects(stat(join(home, 'live.sqlite-wal')), { code: 'ENOENT' })
  await assert.rejects(stat(join(home, 'media/avatar.jpg')), { code: 'ENOENT' })
  const lock = await readFile(join(home, 'yarn.lock'), 'utf8')
  assert.doesNotMatch(lock, /portal:|workspace:\*|checkout/)

  await rm(join(home, 'node_modules'), { recursive: true })
  assert.equal(await projectStatus(home), 'existing')
  await writeFile(join(home, 'satori.yml'), 'existing: keep\n')
  const patch = '.yarn/patches/feature.patch'
  await file(join(home, patch), 'installed')
  await file(join(bundle, patch), 'new release')
  await repairProject(home, bundle)
  assert.equal(await readFile(join(home, patch), 'utf8'), 'installed')
  assert.equal(importFrom(home, 'fixture-feature'), 'compiled:internal:production')
  assert.equal(await readFile(join(home, 'satori.yml'), 'utf8'), 'existing: keep\n')
  assert.equal(await readFile(join(home, 'yarn.lock'), 'utf8'), lock)
})

test('migrates an old Home, keeps custom dependencies and data, and restores the original install on demand', { timeout: 20_000 }, async (t) => {
  const { bundle, home } = await setup(t)
  const { packageManager } = await readJson(join(bundle, manifestName))
  await packageAt(join(home, 'plugins/custom'), { name: 'fixture-custom' }, 'export default "legacy plugin"')
  await writeJson(join(home, manifestName), {
    name: 'old-project', type: 'module', private: true, packageManager,
    dependencies: { 'fixture-custom': 'file:./plugins/custom' },
  })
  await file(join(home, 'yarn.lock'), '')
  const release = releasePath(packageManager)
  await mkdir(dirname(join(home, release)), { recursive: true })
  await cp(join(bundle, release), join(home, release))
  await yarn(home, ['install'], { offline: true })
  const oldManifest = await readFile(join(home, manifestName), 'utf8')
  const oldLock = await readFile(join(home, 'yarn.lock'), 'utf8')
  await file(join(home, 'data/messages'), 'existing data')
  await writeJson(join(home, '.satori-preset.json'), { roots: {}, removed: ['never-restore'] })
  await assert.rejects(migrateProject(home, bundle), /Restore the legacy project's configuration/)
  assert.equal(await readFile(join(home, 'yarn.lock'), 'utf8'), oldLock)

  await file(join(home, 'satori.yml'), 'plugins: []\n')
  await file(join(home, 'satori.yml.preset-v4'), 'previous migration')
  await migrateProject(home, bundle)
  assert.equal(importFrom(home, 'fixture-custom'), 'legacy plugin')
  assert.equal(await startProject(home, home), `${home}:compiled:internal:production`)
  assert.equal(await readFile(join(home, 'satori.yml'), 'utf8'), 'plugins: []\n')
  assert.equal(await readFile(join(home, 'data/messages'), 'utf8'), 'existing data')
  assert.equal(await readFile(join(home, 'satori.yml.preset-v4'), 'utf8'), 'previous migration')
  await file(join(home, 'satori.yml.preset-v5'), '')
  const backup = await lastBackup(home)
  assert.equal(await readFile(join(backup.backup, manifestName), 'utf8'), oldManifest)
  assert.equal(await readFile(join(backup.backup, 'yarn.lock'), 'utf8'), oldLock)
  assert.equal(await restoreProject(home, backup), true)
  assert.equal(await projectStatus(home), 'paused')
  await assert.rejects(stat(join(home, 'satori.yml.preset-v5')), { code: 'ENOENT' })
  assert.equal(importFrom(home, 'fixture-custom'), 'legacy plugin')
  assert.equal(await readFile(join(home, 'yarn.lock'), 'utf8'), oldLock)
  assert.equal(await readFile(join(home, 'satori.yml'), 'utf8'), 'plugins: []\n')
})

test('a package update changes the selected dependency without overwriting the project, and rolls back failed installation', { timeout: 20_000 }, async (t) => {
  const { bundle, home } = await setup(t)
  await createProject(home, bundle)
  await packageAt(join(home, 'plugins/replacement'), { name: 'fixture-feature', version: '2.0.0' }, 'export default "version two"')
  const config = join(home, 'satori.yml')
  await writeFile(config, 'custom configuration\n')
  const previous = await readFile(join(home, 'yarn.lock'), 'utf8')
  await assert.rejects(updatePackage(home, 'fixture-feature', 'file:./missing-package'))
  assert.equal(await readFile(join(home, 'yarn.lock'), 'utf8'), previous)
  assert.equal(importFrom(home, 'fixture-feature'), 'compiled:internal:production')

  await updatePackage(home, 'fixture-feature', 'file:./plugins/replacement')
  assert.equal(importFrom(home, 'fixture-feature'), 'version two')
  assert.equal(await readFile(config, 'utf8'), 'custom configuration\n')
  const backup = await lastBackup(home)
  assert.equal(await readFile(join(backup.backup, 'yarn.lock'), 'utf8'), previous)
  await restoreProject(home, backup)
  assert.equal(importFrom(home, 'fixture-feature'), 'compiled:internal:production')
  assert.equal(await readFile(config, 'utf8'), 'custom configuration\n')
})

test('an interrupted project publication recovers its last good files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'satori-launcher-rollback-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  const backup = `${home}.launcher-backup-testing`
  const stage = `${home}.launcher-stage-testing`
  await file(join(home, 'yarn.lock'), 'old lock')
  await mkdir(backup)
  await mkdir(stage)
  await rename(join(home, 'yarn.lock'), join(backup, 'yarn.lock'))
  await file(join(home, 'yarn.lock'), 'partially installed lock')
  await file(join(home, 'index.js'), 'partially installed entry')
  await file(join(home, 'data/history'), 'user data')
  await writeJson(`${home}.launcher-pending.json`, { stage, backup, paths: [
    { path: 'yarn.lock', had: true, put: true }, { path: 'index.js', had: false, put: true },
  ] })
  await recoverProject(home)
  assert.equal(await readFile(join(home, 'yarn.lock'), 'utf8'), 'old lock')
  assert.equal(await readFile(join(home, 'data/history'), 'utf8'), 'user data')
  await assert.rejects(stat(join(home, 'index.js')), { code: 'ENOENT' })
})

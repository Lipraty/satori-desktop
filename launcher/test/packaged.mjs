import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { constants, readFileSync, watch } from 'node:fs'
import { appendFile, cp, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

if (process.argv.length !== 3) throw new Error('Usage: yarn workspace @satoriapp/launcher test:packaged <packaged executable or macOS .app>')
const input = resolve(process.argv[2])
const mac = process.platform === 'darwin'
const application = input.endsWith('.app') ? input : mac ? dirname(dirname(dirname(input))) : dirname(input)
const source = input.endsWith('.app') ? join(application, 'Contents/MacOS', basename(application, '.app')) : input
const root = await mkdtemp(join(tmpdir(), 'satori-packaged-'))
const copy = join(root, basename(application))
const executable = join(copy, relative(application, source))
const bundle = join(copy, mac ? 'Contents/Resources' : 'resources', 'project-bundle')
const home = join(root, 'project')
const report = join(root, 'report.jsonl')
const children = new Set()
let offset = 0

function records() {
  try {
    // Watch events can arrive before the end of an append.
    return readFileSync(report, 'utf8').split('\n').slice(offset, -1).map(JSON.parse)
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function run() {
  let ready
  let spawnFailure
  let status
  const child = spawn(executable, [`--user-data-dir=${home}`], {
    env: { ...process.env, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1' },
    stdio: 'inherit',
  })
  if (child.pid) children.add(child.pid)
  child.once('error', (error) => { spawnFailure = error; ready?.() })
  child.once('exit', (code, signal) => { status = { code, signal }; children.delete(child.pid); ready?.() })
  return new Promise((resolve, reject) => {
    const finish = (error, result) => {
      ready = undefined
      clearTimeout(timer)
      watcher.close()
      if (error) reject(error)
      else resolve(result)
    }
    const watcher = watch(root, () => ready?.())
    const timer = setTimeout(() => finish(new Error('The packaged app did not complete startup and graceful shutdown in 60 seconds.')), 60_000)
    ready = () => {
      try {
        if (spawnFailure) throw spawnFailure
        if (status && status.code !== 0) throw new Error(`Packaged Electron exited with ${status.signal ?? status.code}`)
        const events = records()
        for (const { pid } of events) if (pid !== child.pid) children.add(pid)
        const failure = events.find(({ state }) => state === 'failed')
        if (failure) throw new Error(failure.error)
        if (!status || !events.some(({ state }) => state === 'quit')) return
        offset += events.length
        finish(undefined, { processId: child.pid, events })
      } catch (error) { finish(error) }
    }
    ready()
  })
}

async function expectReady({ events }) {
  assert.deepEqual(events.map(({ state }) => state), ['ready', 'quit'])
  const [ready, quit] = events
  assert.equal(quit.pid, ready.pid)
  assert.equal(quit.code, 0)
  // Electron's automatic relaunch spawns a process not owned by this Node child.
  // The OS-level singleton lock is not released until that process exits.
  const until = Date.now() + 5_000
  while (Date.now() < until) {
    try { process.kill(quit.pid, 0) } catch (error) {
      if (error.code !== 'ESRCH') throw error
      children.delete(quit.pid)
      return ready.pid
    }
    await delay(25)
  }
  throw new Error(`Packaged Electron process ${quit.pid} remained alive after quit.`)
}

try {
  await cp(application, copy, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true })
  await cp(new URL('packaged-probe.mjs', import.meta.url), join(bundle, 'launcher-smoke.mjs'))
  await appendFile(join(bundle, 'satori.yml'), '\n- id: packaged-smoke\n  name: ./launcher-smoke.mjs\n')
  const first = await run()
  const installedPid = await expectReady(first)
  assert.notEqual(installedPid, first.processId, 'fresh installation relaunched into the project')
  const statePath = join(home, 'node_modules/.yarn-state.yml')
  const installed = await stat(statePath)
  const next = await run()
  assert.equal(await expectReady(next), next.processId, 'existing project started without an installation relaunch')
  const reused = await stat(statePath)
  assert.equal(reused.ino, installed.ino)
  assert.equal(reused.mtimeMs, installed.mtimeMs, 'existing startup reused the Yarn installation')
  console.log('Packaged Electron: offline install, automatic relaunch, sandboxed WebUI and preload, zero-port media, graceful quit, and installation reuse.')
} finally {
  for (const pid of children) {
    try { process.kill(pid) } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  await rm(root, { recursive: true, force: true })
}

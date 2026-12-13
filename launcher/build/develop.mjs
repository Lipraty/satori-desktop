import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseDocument } from 'yaml'
import { startProject } from '../src/start.mjs'
import { legacyVersion, migrateConfig } from '../src/migrate.mjs'

async function save(path, contents, original) {
  if (original === undefined) return writeFile(path, contents, { flag: 'wx', mode: 0o600 })
  if (original === contents) return
  const temp = `${path}.${crypto.randomUUID()}.tmp`
  try {
    await writeFile(temp, contents, { mode: 0o600, flag: 'wx' })
    if (await readFile(path, 'utf8') !== original) throw new Error('Configuration changed during migration.')
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

// A development Home shares the installed project code, never its writable state.
export async function prepareDevelopment(project, home, env = process.env) {
  await mkdir(home, { recursive: true })
  const bootstrap = join(home, 'cordis.yml')
  const config = join(home, 'satoriapp.yml')
  const previous = join(home, 'satori.yml')
  const existing = existsSync(bootstrap) ? await readFile(bootstrap, 'utf8') : undefined
  const root = parseDocument(existing ?? await readFile(join(project, 'cordis.yml'), 'utf8'))
  const app = root.contents?.items?.find(item => item?.get?.('name') === '@satoriapp/config')
  const base = app?.getIn(['config', 'packageBase'])
  if (existing === undefined || base?.endsWith('/boilerplate/package.json')) {
    if (root.errors.length) throw new Error('Repair cordis.yml before migrating.')
    const input = existsSync(config) ? config : existsSync(previous) ? previous : undefined
    const packageBase = pathToFileURL(join(project, 'package.json')).href
    if (input) {
      const source = await readFile(input, 'utf8')
      // An initialized development Home owns its declarations, including empty groups.
      const obsolete = /@satoriapp\/(?:group-client|group-server|web\b|desktop\b|ui\/shell)/.test(source)
      if (base === packageBase && !obsolete && input === config) return
      if (existing === undefined || obsolete || input === previous) {
        const options = input === previous ? { version: await legacyVersion(home) } : { seeded: false }
        const migrated = migrateConfig(source, root, { ...options, bootstrapped: existing !== undefined })
        await save(config, migrated, input === config ? source : undefined)
      }
    }
    app.setIn(['config', 'packageBase'], packageBase)
    await save(bootstrap, root.toString(), existing)
  }
  if (existsSync(config)) return
  const document = parseDocument(await readFile(join(project, 'satoriapp.yml'), 'utf8'))
  const entry = id => document.contents.items.find(item => item.get('id') === id)
  const listener = entry('listener')
  if (env.HOST) listener?.setIn(['config', 'host'], env.HOST)
  if (env.PORT) listener?.setIn(['config', 'port'], Number(env.PORT))
  function enable(id, options) {
    const adapter = entry(id)
    if (!adapter) return
    adapter.delete('disabled')
    adapter.set('config', document.createNode(options))
  }
  if (env.SAD_SP_URL) enable('adapter-satori', { baseUrl: env.SAD_SP_URL, token: env.SAD_SP_TOKEN })
  if (env.QQNT_BRIDGE_URL) enable('adapter-crossgram-qqnt', {
    endpoint: env.QQNT_BRIDGE_URL, token: env.QQNT_BRIDGE_TOKEN, wsEndpoint: env.QQNT_BRIDGE_WS_URL,
  })
  await save(config, document.toString())
}

if (import.meta.main) {
  const project = resolve(import.meta.dirname, '../../boilerplate')
  const home = resolve(process.env.SAD_DATA_DIR ?? '.satori')
  await prepareDevelopment(project, home)
  const ctx = await startProject(home, project, dispose => {
    process.once('SIGINT', dispose)
    process.once('SIGTERM', dispose)
  })
  const listener = ctx.get('std:server')
  if (listener) console.log(`Listening on ${listener.publicUrl}`)
}

import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseDocument } from 'yaml'
import { startProject } from '../src/start.mjs'

// A development Home shares the installed project code, never its writable state.
export async function prepareDevelopment(project, home, env = process.env) {
  await mkdir(home, { recursive: true })
  const bootstrap = join(home, 'cordis.yml')
  const config = join(home, 'satoriapp.yml')
  if (existsSync(bootstrap)) return

  const root = parseDocument(await readFile(join(project, 'cordis.yml'), 'utf8'))
  if (root.errors.length) throw root.errors[0]
  const app = root.contents.items.find(item => item.get('name') === '@satoriapp/config')
  app.setIn(['config', 'packageBase'], pathToFileURL(join(project, 'package.json')).href)
  if (!existsSync(config)) {
    const document = parseDocument(await readFile(join(project, 'satoriapp.yml'), 'utf8'))
    if (document.errors.length) throw document.errors[0]
    const entry = id => document.contents.items.find(item => item.get('id') === id)
    const listener = entry('listener')
    if (env.HOST) listener.setIn(['config', 'host'], env.HOST)
    if (env.PORT) listener.setIn(['config', 'port'], Number(env.PORT))
    function enable(id, options) {
      const adapter = entry(id)
      adapter.delete('disabled')
      adapter.set('config', document.createNode(options))
    }
    if (env.SAD_SP_URL) enable('adapter-satori', { baseUrl: env.SAD_SP_URL, token: env.SAD_SP_TOKEN })
    if (env.QQNT_BRIDGE_URL) enable('platform-qqnt', {
      endpoint: env.QQNT_BRIDGE_URL, token: env.QQNT_BRIDGE_TOKEN, wsEndpoint: env.QQNT_BRIDGE_WS_URL,
    })
    await writeFile(config, document.toString(), { mode: 0o600, flag: 'wx' })
  }
  await writeFile(bootstrap, root.toString(), { mode: 0o600, flag: 'wx' })
}

if (import.meta.main) {
  const project = resolve(import.meta.dirname, '../../boilerplate')
  const home = resolve(process.env.SAD_DATA_DIR ?? '.satori')
  await prepareDevelopment(project, home)
  const { ctx, ready } = await startProject(home, project)
  process.once('SIGINT', ctx.fiber.dispose)
  process.once('SIGTERM', ctx.fiber.dispose)
  await ready
  const listener = ctx.get('std:server')
  if (listener) console.log(`Listening on ${listener.publicUrl}`)
}

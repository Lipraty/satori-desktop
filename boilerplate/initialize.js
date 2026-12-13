import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseDocument } from 'yaml'

// A development Home shares the installed project code, never its writable state.
export async function initialize(home, env = process.env) {
  const document = parseDocument(await readFile(new URL('./satori.yml', import.meta.url), 'utf8'))
  const entry = id => document.contents.items.find(item => item.get('id') === id)
  const listener = entry('web').get('config').items.find(item => item.get('id') === 'listener')
  if (env.HOST) listener.setIn(['config', 'host'], env.HOST)
  if (env.PORT) listener.setIn(['config', 'port'], Number(env.PORT))
  function enable(id, config) {
    const adapter = entry(id)
    adapter.delete('disabled')
    adapter.set('config', document.createNode(config))
  }
  if (env.SAD_SP_URL) enable('adapter-satori', { baseUrl: env.SAD_SP_URL, token: env.SAD_SP_TOKEN })
  if (env.QQNT_BRIDGE_URL) enable('adapter-crossgram-qqnt', {
    endpoint: env.QQNT_BRIDGE_URL, token: env.QQNT_BRIDGE_TOKEN, wsEndpoint: env.QQNT_BRIDGE_WS_URL,
  })
  await mkdir(home, { recursive: true })
  await writeFile(join(home, 'satori.yml'), document.toString(), { flag: 'wx', mode: 0o600 })
}

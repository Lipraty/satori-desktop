import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import electron from 'electron'
import fixture from '../../fixtures/koishi-sp/server.cjs'
import { client, startFixtureServer } from './support.mjs'

const browser = fileURLToPath(new URL('browser.mjs', import.meta.url))

test('Chromium: send once, hide the outgoing message, and reopen the reply offline', { timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'satori-browser-'))
  const dataDir = join(dir, 'home')
  const token = crypto.randomUUID()
  let server, sp
  t.after(async () => {
    await server?.close()
    await sp?.stop()
    await rm(dir, { recursive: true, force: true })
  })
  const visit = mode => promisify(execFile)(electron, [browser, '--user-data-dir=' + join(dir, mode)], {
    env: { ...process.env, TEST_WEB_URL: server.url, TEST_WEB_MODE: mode }, signal: t.signal, timeout: 12000,
  })
  sp = await fixture.startFixture({ token })
  server = await startFixtureServer({ dataDir, sp: { url: sp.url, token } })
  await visit('send')
  await client(server.url, t.signal).call('config.update', { id: 'adapter-satori', disabled: true })
  await server.close()
  await sp.stop()
  sp = undefined
  server = await startFixtureServer({ dataDir })
  await visit('offline')
})

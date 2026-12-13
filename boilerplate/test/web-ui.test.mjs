import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { client, entry, startFixtureServer, until, watch, waitForValue } from './support.mjs'

test('removing storage withdraws Chat actions and assets; restoring it remounts the page', { timeout: 5000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'satori-web-'))
  let server
  t.after(async () => {
    await server?.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  server = await startFixtureServer({ dataDir })
  const app = client(server.url, t.signal)
  const chat = async () => (await app.call('ui.entry.list')).entries.find(item => item.name === 'chat')
  const first = await until(chat, t.signal)
  const reader = watch(t, server.url, 'config.snapshot')
  await waitForValue(reader, snapshot => entry(snapshot, 'local:im')?.state === 'active')
  await app.call('config.update', { id: 'local:sqlite', disabled: true })
  await waitForValue(reader, snapshot => entry(snapshot, 'local:im')?.state === 'pending')
  await reader.return()
  assert.equal(await chat(), undefined)
  assert.equal((await app.request(first.src)).status, 404)
  assert.equal((await app.raw('im.status'))[1].error, 'Unknown RPC route: im.status')
  assert.equal((await app.call('config.reload', { id: 'local:sqlite' })).ok, false)
  await app.call('config.update', { id: 'local:sqlite', disabled: false })
  const restored = await until(chat, t.signal)
  await app.call('im.status')
  const module = await app.request(restored.src)
  assert.match(module.headers.get('content-type'), /javascript/)
  await module.body?.cancel()
  assert.match((await app.request('/plugins')).headers.get('content-type'), /text\/html/)
})

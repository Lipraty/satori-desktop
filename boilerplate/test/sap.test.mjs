import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import fixture from '../../fixtures/koishi-sp/server.cjs'
import { client, entry, startFixtureServer, until, waitFor } from './support.mjs'

test('a remote Chat uses the host IM binding without copying its history or gaining configuration access', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sap-hosts-'))
  const dataDir = join(dir, 'client')
  const token = 'server-access-only'
  const sp = await fixture.startFixture({ token: 'echo-fixture' })
  let origin, local
  t.after(async () => {
    await local?.close()
    await origin?.close()
    await sp.stop()
    await rm(dir, { recursive: true, force: true })
  })
  origin = await startFixtureServer({ dataDir: join(dir, 'origin'), sp: { url: sp.url, token: 'echo-fixture' } })
  const owner = client(origin.url, t.signal)
  const overlap = await owner.call('config.create', {
    id: 'gateway', name: '@satoriapp/sap-server', config: { path: '', token },
  })
  assert.equal(overlap.ok, false)
  const create = await owner.call('config.create', {
    id: 'gateway', name: '@satoriapp/sap-server', config: { path: '/public/im', token },
  })
  assert.equal(create.ok, true)
  assert.doesNotMatch(JSON.stringify(create), /server-access-only/)
  await mkdir(dataDir)
  const baseUrl = origin.url + '/public/im'
  local = await startFixtureServer({ dataDir, plugins: [
    { id: 'http', name: '@cordisjs/http' },
    { id: 'remote', name: '@satoriapp/adapter-sap', config: { baseUrl, token } },
  ] })
  const app = client(local.url, t.signal)
  const login = await until(async () => {
    const [, response] = await app.raw('login.list')
    return response.data?.find(item => item.user?.id === 'echo-bot')
  }, t.signal)
  const remote = entry(await app.call('config.snapshot'), 'remote')
  assert.equal(remote.adapter, false)
  assert.deepEqual(remote.config.token, { $secret: 'keep' })
  const { conversation_id } = await app.call('user.channel.create', { login: { sn: login.sn }, body: { user_id: 'peer' } })
  await until(async () => (await app.call('conversation.list')).some(item => item.conversation_id === conversation_id), t.signal)
  const events = await app.events()
  const sent = await app.call('message.create', { conversation_id, content: '<hello>' })
  const echo = await waitFor(events, 'message-created', event => event.message.user.id === 'peer')
  assert.equal(echo.message.channel_id, 'echo')
  const page = await owner.call('message.list', { conversation_id })
  assert.deepEqual(page.data.map(m => m.uid), [sent.uid, echo.message.uid])
  await app.call('conversation.pin', { conversation_id, pinned: true })
  const pinned = await until(async () => (await app.call('conversation.list')).find(item => item.pinned), t.signal)
  assert.equal(pinned.conversation_id, conversation_id)
  assert.equal((await owner.call('conversation.list'))[0].pinned, true)
  assert.equal((await readdir(dataDir)).some(file => file.startsWith('im.sqlite')), false)
  await owner.call('config.update', { id: 'gateway', disabled: true })
  await until(async () => entry(await app.call('config.snapshot'), 'client:chat')?.state === 'pending', t.signal)
  assert.ok((await app.call('ui.entry.list')).entries.some(item => item.name === 'settings'))
  assert.equal((await owner.call('conversation.list'))[0].channel_id, 'echo')
})

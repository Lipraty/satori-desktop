import assert from 'node:assert/strict'
import { on, once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import fixtureModule from '../../fixtures/koishi-sp/server.cjs'
import { startFixtureServer } from './support.mjs'

async function frame(socket, matches, signal) {
  for await (const [data] of on(socket, 'message', { signal, close: ['close'] })) {
    const value = JSON.parse(data.toString())
    if (matches(value)) return value
  }
  throw new Error('WebSocket closed before the expected frame.')
}

test('one standalone listener serves native Satori and IM HTTP transports', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'satori-native-http-'))
  let fixture
  let server
  let socket
  t.after(async () => {
    socket?.terminate()
    await server?.close()
    await fixture?.stop()
    await rm(directory, { recursive: true, force: true })
  })

  const token = 'local-fixture-token'
  fixture = await fixtureModule.startFixture({ token })
  server = await startFixtureServer({ dataDir: join(directory, 'data'), sp: { url: fixture.url, token } })
  const request = (path, options) => fetch(server.url + path, { ...options, signal: t.signal })
  const post = (path, body, headers) => request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  })

  for (;;) {
    const response = await post('/v1/meta', {})
    if (response.status === 200) {
      const meta = await response.json()
      if (meta.logins.some(login => login.user?.id === 'echo-bot' && login.platform === 'local-echo')) break
    } else {
      await response.body?.cancel()
    }
    await setTimeout(10, undefined, { signal: t.signal })
  }
  const loginProjection = await post('/rpc', { route: 'adapter.logins' })
  const { data: logins } = await loginProjection.json()
  assert.equal(logins.find(login => login.user?.id === 'echo-bot')?.adapter_id, 'adapter-satori')
  const events = await request('/rpc/events')
  assert.match(events.headers.get('content-type'), /^text\/event-stream\b/)
  const reader = events.body.getReader()
  const eventsClosed = (async () => {
    try {
      while (!(await reader.read()).done) { /* Drain until shutdown. */ }
    } catch {
      // Closing an active HTTP connection may surface as a stream error.
    }
  })()

  socket = new WebSocket(server.url.replace(/^http:/, 'ws:') + '/v1/events')
  await once(socket, 'open', { signal: t.signal })
  const ready = frame(socket, value => value.op === 4, t.signal)
  socket.send(JSON.stringify({ op: 3, body: {} }))
  const readyBody = (await ready).body
  assert.equal(readyBody.logins.find(login => login.user?.id === 'echo-bot')?.platform, 'local-echo')
  const pong = frame(socket, value => value.op === 2, t.signal)
  socket.send(JSON.stringify({ op: 1, body: {} }))
  await pong

  const event = frame(socket, value => value.op === 0 && value.body.message?.content === 'Echo: native message', t.signal)
  const message = await post('/v1/message.create', { channel_id: 'echo', content: 'native message' }, {
    'Satori-Platform': 'local-echo', 'Satori-User-Id': 'echo-bot',
  })
  const sent = await message.json()
  assert.deepEqual(sent.map(({ content, user }) => [content, user.id]), [['native message', 'echo-bot']])
  const received = (await event).body
  assert.deepEqual([received.message.channel.id, received.message.user.id], ['echo', 'peer'])
  assert.deepEqual(['seq' in sent[0], 'seq' in received.message], [false, false])

  const socketClosed = once(socket, 'close', { signal: t.signal })
  await server.close()
  await Promise.all([socketClosed, eventsClosed])
  server = undefined
})

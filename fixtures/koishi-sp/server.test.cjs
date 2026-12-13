const assert = require('node:assert/strict')
const { on, once } = require('node:events')
const { test } = require('node:test')
const { startFixture } = require('./server.cjs')

const token = 'test-token'

async function nextFrame(socket, predicate) {
  for await (const [event] of on(socket, 'message', { signal: AbortSignal.timeout(3000) })) {
    const frame = JSON.parse(event.data)
    if (predicate(frame))
      return frame.body
  }
}

async function connect(url, signal) {
  const socket = new WebSocket(url.replace(/^http:/, 'ws:') + '/v1/events')
  signal.addEventListener('abort', () => socket.close(), { once: true })
  await once(socket, 'open', { signal: AbortSignal.timeout(3000) })
  return socket
}

test('Koishi serves SP discovery, message.create and a message-created event', { timeout: 5000 }, async (t) => {
  const fixture = await startFixture({ token })
  t.after(fixture.stop)
  const socket = await connect(fixture.url, t.signal)
  const ready = nextFrame(socket, frame => frame.op === 4)
  socket.send(JSON.stringify({ op: 3, body: { token } }))
  const { logins } = await ready
  const [login] = logins
  assert.deepEqual(logins.map(({ platform, status, user }) => [platform, status, user.id]), [['local-echo', 1, 'echo-bot']])

  const headers = {
    'Authorization': 'Bearer ' + token,
    'Content-Type': 'application/json',
    'Satori-Platform': login.platform,
    'Satori-User-ID': login.user.id,
  }
  async function call(route, body) {
    const response = await fetch(fixture.url + '/v1/' + route, { method: 'POST', headers, body: JSON.stringify(body), signal: t.signal })
    assert.equal(response.status, 200, route)
    return response.json()
  }

  assert.deepEqual(await call('login.get', {}), login)
  const channel = await call('user.channel.create', { user_id: 'peer' })
  const received = nextFrame(socket, frame => frame.op === 0 && frame.body.type === 'message-created')
  const [[sent], event] = await Promise.all([
    call('message.create', { channel_id: channel.id, content: '你好 <b>Koishi</b>' }),
    received,
  ])
  assert.ok(sent.id)
  assert.equal(sent.content, '你好 <b>Koishi</b>')
  assert.equal(sent.user.id, login.user.id)
  assert.equal(sent.channel.id, channel.id)
  assert.ok(Number.isInteger(sent.created_at))
  assert.equal(event.login.user.id, login.user.id)
  assert.equal(event.channel.id, channel.id)
  assert.equal(event.user.id, 'peer')
  assert.notEqual(event.message.id, sent.id)
  assert.ok(event.message.id)
  assert.equal(event.message.content, 'Echo: 你好 <b>Koishi</b>')
  const history = await call('message.list', { channel_id: channel.id, order: 'asc' })
  assert.deepEqual(history.data, [sent, event.message])
  assert.ok(Number.isInteger(event.sn))
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(3000) })
  socket.close()
  await closed
})

test('Koishi refuses an invalid SP token on both transports', { timeout: 5000 }, async (t) => {
  const fixture = await startFixture({ token })
  t.after(fixture.stop)
  const response = await fetch(fixture.url + '/v1/login.get', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer wrong',
      'Content-Type': 'application/json',
      'Satori-Platform': 'local-echo',
      'Satori-User-ID': 'echo-bot',
    },
    body: '{}',
    signal: t.signal,
  })
  assert.equal(response.status, 403)
  await response.text()

  const socket = await connect(fixture.url, t.signal)
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(3000) })
  socket.send(JSON.stringify({ op: 3, body: { token: 'wrong' } }))
  const [event] = await closed
  assert.equal(event.code, 4004)
})

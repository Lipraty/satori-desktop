import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import Http from '@cordisjs/http'
import Adapter from '@satoriapp/adapter-sap'
import { Context } from 'cordis'
import { WebSocketServer } from 'ws'

test('an event gap withdraws stale calls and never retries an unconfirmed send', { timeout: 5000 }, async t => {
  const login = { sn: 1, platform: 'example', user: { id: 'self' }, adapter: 'example', status: 1, features: [] }
  const sends = []
  let socket
  const http = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request.setEncoding('utf8')) body += chunk
    if (request.url === '/v1/message.create') {
      sends.push(JSON.parse(body).content)
      // The server has committed the write, but the HTTP response is still outstanding.
      socket.send(JSON.stringify({ op: 0, body: { sn: 2, type: 'login-removed', login } }))
    } else if (request.url === '/v1/login.list') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [login] }))
    } else response.writeHead(404).end()
  })
  const ws = new WebSocketServer({ server: http, path: '/v1/events' })
  ws.on('connection', peer => {
    socket = peer
    peer.once('message', () => peer.send(JSON.stringify({ op: 4, body: { sn: 0, logins: [login] } })))
  })
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    for (const peer of ws.clients) peer.terminate()
    ws.close()
    http.closeAllConnections()
    http.close()
  })
  await once(http.listen(0, '127.0.0.1'), 'listening')
  await ctx.use(Http)
  const first = Promise.withResolvers()
  const recovered = Promise.withResolvers()
  const removed = []
  ctx.on('im/login-removed', event => removed.push(event.login.sn))
  let connected = false
  ctx.inject(['im'], scope => {
    if (connected) recovered.resolve(scope.im)
    else first.resolve(scope.im)
    connected = true
  })
  await ctx.use(Adapter, { baseUrl: `http://127.0.0.1:${http.address().port}`, token: 'local-test', retryInterval: 20 })
  const old = (await first.promise).as({ sn: 1 })
  await assert.rejects(old.createMessage('room', 'send once'), { code: 'send_unconfirmed' })
  const im = await recovered.promise
  assert.deepEqual((await im.getLoginList()).map(item => item.user.id), ['self'])
  assert.deepEqual(removed, [])
  assert.deepEqual(sends, ['send once'])
})

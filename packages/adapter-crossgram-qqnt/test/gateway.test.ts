import Http from '@cordisjs/http'
import Server from '@cordisjs/server'
import Satori, { Context, parse, Universal } from '@satorijs/core'
import SatoriServer from '@satorijs/plugin-server'
import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import { EventEmitter, on, once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import CrossgramQqntBot from '@satoriapp/adapter-crossgram-qqnt'
import type { SendManifest } from '../src/bridge/wire.ts'

const bridgeToken = 'mock-bridge-token'
const satoriToken = 'mock-satori-token'
const group = { id: '701', kind: 'group', title: 'Test group' } as const
const friend = { id: 'u_friend', numericId: '702', name: 'Friend' }
const direct = { id: friend.id, kind: 'direct', title: 'Test friend' }
const timestamp = 1730000000
const locator = { messageId: 'm2', elementId: 'image', sourcePath: '/private/test.jpg' }
const old = { id: 'm1', conversationId: group.id, senderId: friend.id, timestamp, msgSeq: '9', parts: [{ type: 'text', text: 'Earlier' }] }
const latest = {
  ...old,
  id: 'm2', msgSeq: '10', sender: { ...friend, alias: 'Group nickname' }, replyToId: 'm1',
  parts: [
    { type: 'text', text: '🌟 <hello> @Friend!', entities: [{ type: 'mention', offset: 11, length: 7, userId: friend.id }] },
    { type: 'media', media: { kind: 'image', width: 40, height: 30, locator } },
    { type: 'text', text: ' [Smile]', entities: [{ type: 'qq-face', offset: 1, length: 7, faceId: '14', faceType: 1 }] },
    { type: 'multi-forward', title: 'Chat history', preview: 'Friend: <hello>' },
  ],
}

async function collect(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

async function mockBridge(t: TestContext) {
  const sends: { manifest: SendManifest, body: Buffer }[] = []
  const deletes: unknown[] = []
  const connections = new EventEmitter()
  const wss = new WebSocketServer({ noServer: true })
  const status = { protocolVersion: 36, ready: true, selfUid: 'u_self', selfUin: '700' }
  const server = createServer(async (req, res) => {
    const json = (data: unknown) => res.setHeader('content-type', 'application/json').end(JSON.stringify(data))
    if (req.headers.authorization !== `Bearer ${bridgeToken}`) {
      res.writeHead(401).end()
      return
    }
    const { pathname, searchParams } = new URL(req.url!, 'http://mock')
    switch (`${req.method} ${pathname}`) {
      case 'GET /v1/status': json(status); break
      case 'GET /v1/dialogs':
        json(searchParams.get('cursor') === 'page+2' ? { conversations: [group] } : { conversations: [direct], nextCursor: 'page+2' })
        break
      case 'GET /v1/contacts':
        json(searchParams.get('cursor') === 'contacts+2'
          ? { users: [friend] }
          : { users: [{ id: 'u_self' }, friend], nextCursor: 'contacts+2' })
        break
      case 'GET /v1/conversations/701': json(group); break
      case 'GET /v1/conversations/resolve':
        if (searchParams.get('kind') === 'friend' && searchParams.get('id') === friend.numericId) json(direct)
        else res.writeHead(404).end()
        break
      case 'GET /v1/conversations/701/history':
        json({ messages: [latest, old], nextCursor: 'cursor+2' })
        break
      case 'POST /v1/messages/get': {
        const { conversationId, messageId } = JSON.parse((await collect(req)).toString())
        const message = [latest, old].find(message => message.conversationId === conversationId && message.id === messageId)
        if (message) json(message)
        else res.writeHead(404).end()
        break
      }
      case 'POST /v1/messages': {
        const header = req.headers['x-qqnt-manifest']
        if (typeof header !== 'string') { res.writeHead(400).end(); break }
        const manifest: SendManifest = JSON.parse(Buffer.from(header, 'base64url').toString())
        sends.push({ manifest, body: await collect(req) })
        json({ ...old, id: `sent-${sends.length}`, senderId: status.selfUid, replyToId: manifest.replyToId, parts: manifest.textParts ?? [] })
        break
      }
      case 'POST /v1/messages/delete':
        deletes.push(JSON.parse((await collect(req)).toString()))
        json({ ok: true })
        break
      case 'POST /v1/files/asset': {
        const body = JSON.parse((await collect(req)).toString())
        if (body.sourcePath !== locator.sourcePath || req.headers.range !== 'bytes=1-2') { res.writeHead(400).end(); break }
        res.writeHead(206, { 'content-type': 'image/jpeg', 'content-range': 'bytes 1-2/3' }).end('bc')
        break
      }
      default: res.writeHead(404).end()
    }
  })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url!, 'http://mock')
    if (url.pathname !== '/v1/events/ws' || req.headers.authorization !== `Bearer ${bridgeToken}`) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
      return
    }
    if (!status.ready) { socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n'); return }
    wss.handleUpgrade(req, socket, head, ws => connections.emit('socket', ws, url.searchParams.get('lastEventId')))
  })
  t.after(async () => {
    for (const client of wss.clients) client.terminate()
    wss.close()
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    server.close(err => err ? reject(err) : resolve())
    await promise
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening', { signal: t.signal })
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    status, connections, sends, deletes,
  }
}

function event(ws: WebSocket, id: string, body: object) {
  ws.send(JSON.stringify({ id, event: { conversation: group, ...body } }))
}

async function context(t: TestContext) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.use(Http)
  await ctx.use(Satori)
  return ctx
}

function online(ctx: Context, t: TestContext) {
  const events = new EventEmitter()
  const dispose = ctx.on('login-updated', (session) => {
    if (session.bot.status === Universal.Status.ONLINE) events.emit('online')
  })
  return once(events, 'online', { signal: t.signal }).finally(dispose)
}

const options = { timeout: 6000 }
test('restores a QQ login and resumes message events from the last delivered cursor', options, async (t) => {
  const ctx = await context(t)
  const bridge = await mockBridge(t)
  bridge.status.ready = false
  const bot = await ctx.use(CrossgramQqntBot, { endpoint: new URL(bridge.endpoint).origin, token: bridgeToken })
  ok(bot)
  equal((await bot.getLogin()).status, Universal.Status.OFFLINE)
  const opened = once(bridge.connections, 'socket', { signal: t.signal })
  const firstOnline = online(ctx, t)
  bridge.status.ready = true
  const [ws, cursor]: [WebSocket, string | null] = await opened
  equal(cursor, null)
  await firstOnline
  equal((await bot.getLogin()).user?.id, bridge.status.selfUid)

  const pong = once(ws, 'pong', { signal: t.signal })
  ws.ping('heartbeat')
  equal((await pong)[0].toString(), 'heartbeat')
  const guilds = await bot.getGuildList()
  equal((await bot.getGuildList(guilds.next)).data[0].id, group.id)
  equal((await bot.getChannelList()).data[0].type, Universal.Channel.Type.DIRECT)
  equal((await bot.getChannelList(group.id)).data[0].id, group.id)
  equal((await bot.getChannel(group.id)).name, group.title)
  const contacts = await bot.getFriendList()
  deepStrictEqual(contacts.data.map(friend => friend.user?.id), ['u_friend'])
  equal((await bot.getFriendList(contacts.next)).data[0].user?.id, friend.id)
  equal((await bot.createDirectChannel(friend.numericId)).id, direct.id)

  const sessions = new EventEmitter()
  ctx.on('message-created', session => { sessions.emit('created', session) })
  ctx.on('message-deleted', session => { sessions.emit('deleted', session) })
  const created = once(sessions, 'created', { signal: t.signal })
  event(ws, 'bridge-frame+2', { type: 'message', message: latest })
  const [session] = await created
  equal(session.guildId, group.id)
  equal(session.userId, friend.id)
  equal(session.timestamp, timestamp * 1000)
  equal(session.quote.id, old.id)
  equal(session.elements[1].attrs.id, friend.id)

  const reopened = once(bridge.connections, 'socket', { signal: t.signal })
  const backOnline = online(ctx, t)
  ws.close(1012)
  const [replacement, lastEventId]: [WebSocket, string] = await reopened
  equal(lastEventId, 'bridge-frame+2')
  await backOnline
  const deletion = once(sessions, 'deleted', { signal: t.signal })
  event(replacement, 'bridge-frame+3', { type: 'message-delete', timestamp, messageIds: [latest.id] })
  const [removed] = await deletion
  equal(removed.messageId, latest.id)
  equal(removed.channelId, group.id)

  const closed = once(replacement, 'close', { signal: t.signal })
  await bot.dispose()
  equal((await closed)[0], 1000)
})

test('serves authenticated standard Satori HTTP and WS, including media and message writes', options, async (t) => {
  const ctx = await context(t)
  const bridge = await mockBridge(t)
  await ctx.use(Server, { host: '127.0.0.1', port: 0 })
  const gateway = await ctx.use(SatoriServer, { path: '/qq', token: satoriToken, webhooks: [] })
  ok(gateway)
  const ready = online(ctx, t)
  const opened = once(bridge.connections, 'socket', { signal: t.signal })
  const bot = await ctx.use(CrossgramQqntBot, {
    endpoint: bridge.endpoint + '/', token: bridgeToken,
    wsEndpoint: bridge.endpoint.replace('http:', 'ws:') + '/events/ws',
  })
  ok(bot)
  const [bridgeSocket]: [WebSocket] = await opened
  await ready

  const headers = {
    'Authorization': `Bearer ${satoriToken}`, 'Satori-Platform': 'qqnt',
    'Satori-User-ID': bridge.status.selfUid, 'Content-Type': 'application/json',
  }
  const url = gateway.url
  const call = (method: string, data: object = {}, auth = headers) => fetch(`${url}/v1/${method}`, {
    method: 'POST', headers: auth, body: JSON.stringify(data), signal: t.signal,
  })
  const api = async (method: string, data?: object) => {
    const res = await call(method, data)
    equal(res.status, 200, method)
    return res.json()
  }
  equal((await call('meta', {}, { ...headers, Authorization: 'Bearer wrong' })).status, 403)
  equal((await api('login.get')).status, Universal.Status.ONLINE)
  const chat = { channel_id: group.id }
  const { data } = await api('message.list', chat)
  deepStrictEqual(data.map(message => message.id), ['m1', 'm2'])
  equal(data[1].created_at, timestamp * 1000)
  equal(data[1].member.nick, latest.sender.alias)
  const content = parse(data[1].content)
  deepStrictEqual(content.map(element => element.type), ['quote', 'text', 'at', 'text', 'img', 'text', 'qqnt:face', 'qqnt:forward'])
  equal(content[0].attrs.id, old.id)
  equal(content[1].attrs.content, '🌟 <hello> ')
  equal(content[2].attrs.id, friend.id)
  equal(content[4].attrs.width, '40')
  equal((await api('message.get', { ...chat, message_id: latest.id })).quote.id, old.id)
  const asset = content[4].attrs.src.replace('internal:', `${url}/v1/internal/`)
  const res = await fetch(asset, { signal: t.signal, headers: { Range: 'bytes=1-2' } })
  equal(res.status, 206)
  equal(res.headers.get('content-range'), 'bytes 1-2/3')
  equal(await res.text(), 'bc')

  const created = await api('message.create', { ...chat, content: 'Hi <quote id="m1"/><at id="u_friend" name="Friend"/> &amp; <at type="all"/>' })
  equal(created[0].id, 'sent-1')
  deepStrictEqual(bridge.sends[0].manifest, {
    conversationId: group.id, replyToId: old.id,
    textParts: [
      { type: 'text', text: 'Hi ' },
      { type: 'text', text: '@Friend & ', entities: [{ type: 'mention', offset: 0, length: 7, userId: friend.id }] },
      { type: 'text', text: '@全体成员', entities: [{ type: 'mention-all', offset: 0, length: 5 }] },
    ],
  })
  const sent = await api('message.create', {
    ...chat, content: '<img src="data:image/png;base64,YQ==" title="a.png"/> between <img src="data:image/png;base64,YmM=" title="b.png"/>',
  })
  equal(sent[0].id, 'sent-2')
  const { manifest, body } = bridge.sends[1]
  equal(manifest.mediaFraming, 'length-prefixed-v1')
  deepStrictEqual(manifest.parts?.map(part => part.type === 'media' ? part.media.name : part.text), ['a.png', ' between ', 'b.png'])
  deepStrictEqual(body, Buffer.from('00000001610000000000000002626300000000', 'hex'))
  equal((await call('message.delete', { ...chat, message_id: created[0].id })).status, 204)
  deepStrictEqual(bridge.deletes, [{ conversationId: group.id, messageIds: ['sent-1'] }])

  const ws = new WebSocket(url.replace('http:', 'ws:') + '/v1/events')
  t.after(() => ws.terminate())
  const frames = on(ws, 'message', { signal: t.signal })
  const frame = async () => JSON.parse((await frames.next()).value![0].toString())
  await once(ws, 'open', { signal: t.signal })
  ws.send(JSON.stringify({ op: Universal.Opcode.IDENTIFY, body: { token: satoriToken } }))
  const login = await frame()
  equal(login.op, Universal.Opcode.READY)
  equal(login.body.logins[0].user.id, bridge.status.selfUid)
  event(bridgeSocket, 'stream-4', { type: 'message', message: latest })
  const incoming = await frame()
  equal(incoming.op, Universal.Opcode.EVENT)
  equal(incoming.body.type, 'message-created')
  equal(incoming.body.message.id, latest.id)
  equal(parse(incoming.body.message.content)[0].type, 'quote')
  event(bridgeSocket, 'stream-5', { type: 'message-edit', message: { ...old, parts: [{ type: 'text', text: 'Edited' }] } })
  const { body: edited } = await frame()
  deepStrictEqual([edited.type, edited.message.id, edited.message.content], ['message-updated', old.id, 'Edited'])
  event(bridgeSocket, 'stream-6', { type: 'message-delete', timestamp, messageIds: [latest.id] })
  const removed = await frame()
  equal(removed.op, Universal.Opcode.EVENT)
  equal(removed.body.type, 'message-deleted')
  equal(removed.body.message.id, latest.id)
  equal(removed.body.timestamp, timestamp * 1000)
  await frames.return?.()
  const wsClosed = once(ws, 'close', { signal: t.signal })
  ws.close()
  await wsClosed
})

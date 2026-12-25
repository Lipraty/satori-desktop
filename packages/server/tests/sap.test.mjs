import Database from '@cordisjs/database'
import SQLite from '@cordisjs/database-sqlite'
import Fs from '@cordisjs/fs'
import Http from '@cordisjs/http'
import Server from '@cordisjs/server'
import Chat from '@satoriapp/chat'
import Client from '@satoriapp/client'
import IM from '@satoriapp/im'
import { Universal as U } from '@satoriapp/protocol'
import Rpc from '@satoriapp/rpc'
import SAP from '@satoriapp/server'
import Satori, { Bot, Context } from '@satorijs/core'
import { deepEqual, equal, ok, rejects } from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { WebSocket } from 'ws'

async function setup(t) {
  const host = new Context(), client = new Context()
  t.after(async () => {
    await client.fiber.dispose()
    await host.fiber.dispose()
  })
  for (const plugin of [Fs, Database, Http, Satori]) await host.use(plugin)
  await host.use(SQLite, { path: ':memory:' })
  await host.use(IM)
  const bot = new Bot(host, {}, 'mock')
  bot.user = { id: 'self' }
  bot.online()
  const token = randomUUID()
  await host.use(Server, { host: '127.0.0.1', port: 0 })
  await host.use(SAP, { token })
  const baseUrl = `http://127.0.0.1:${host.std.server.port}/sap`
  await client.use(Http)
  const ready = Promise.withResolvers()
  client.inject(['im'], () => { ready.resolve() })
  await client.use(Client, { baseUrl, token })
  await ready.promise
  return { host, bot, client, im: client.im, api: client.im.login('mock', 'self'), baseUrl, token }
}

test('SAP carries IM methods, receipts and projected events to Chat without a local Bot or database', { timeout: 8000 }, async t => {
  const { host, bot, client, im, api } = await setup(t)
  equal(client.get('satori'), undefined)
  equal(client.get('database'), undefined)
  for (const { name } of Object.values(U.Methods)) {
    const target = name === 'getLoginList' || name === 'getConversationList' ? im : api
    equal(typeof target[name], 'function', name)
  }
  deepEqual(await im.getLoginList(), JSON.parse(JSON.stringify(await host.im.getLoginList())))
  await client.use(Rpc)
  await client.use(Chat)
  const stream = client.rpc.call('im.watchMessages', 'mock', 'self', 'room')[Symbol.asyncIterator]()
  deepEqual((await stream.next()).value, [])
  const channel = { id: 'room', type: 0 }
  const message = { id: '1', content: '<at id="x"/>', createdAt: Date.now() }
  bot.dispatch(bot.session({ type: 'message-created', channel, message, user: { id: 'x' } }))
  const [event] = (await stream.next()).value
  equal(event.type, 'message-created')
  const { data: [row] } = await api.getMessageList('room', undefined, 'before', 5, 'asc')
  equal(event.message.seq, row.seq)
  equal(typeof row.seq, 'string')
  equal(row.content, message.content)
  equal(await api.readMessage('room', row.seq), undefined)
  equal((await api.updateConversation('room', { pinned: true })).pinned, true)
  equal((await im.getConversationList()).data[0].unread, 0)
  equal((await api.searchEvent({ type: 'message-created', message: { id: '1' } })).data.length, 1)
  const permissions = 2n ** 62n + 1n
  bot.getGuildRoleList = async () => ({ data: [{ id: 'admin', permissions }] })
  equal((await api.getGuildRoleList('guild')).data[0].permissions, permissions)
  bot.createGuildRole = async (guild, data) => ({ id: guild, ...data })
  deepEqual(await api.createGuildRole('g', { permissions }), { id: 'g', permissions })
  const referrer = { unmodified_Key: { permissions: 'literal' } }
  bot.createMessage = async (id, content, meta) => [{ id, content, referrer: meta }]
  deepEqual(await api.createMessage('room', 'hello', referrer), [{ id: 'room', content: 'hello', referrer }])
  await client.rpc.call('im.createMessage', 'mock', 'self', 'room', '<at id="x"/>', '1', [
    { name: 'a.txt', type: 'text/plain', data: new TextEncoder().encode('test').buffer },
  ])
  equal((await api.getMessageList('room')).data.length, 1)
  await stream.return()
})

test('SAP media, identity headers, authentication and error boundaries', { timeout: 8000 }, async t => {
  const { bot, api, client, im, baseUrl, token } = await setup(t)
  const headers = { authorization: `Bearer ${token}` }
  const post = (name, extra = headers) => fetch(`${baseUrl}/v1/${name}`, { method: 'POST', headers: extra, body: '{}' })
  equal((await post('login.list', {})).status, 401)
  equal((await post('toString')).status, 404)
  equal((await post('login.get')).status, 403)
  const sn = { ...headers, 'satori-login-sn': String(bot.sn) }
  equal((await (await post('login.get', sn)).json()).user.id, 'self')
  equal((await post('login.get', { ...sn, 'satori-user-id': 'self' })).status, 403)
  bot.createDirectChannel = async () => { throw new Error('private platform error') }
  await rejects(api.createDirectChannel('x'), error => error.response.status === 500)
  const failure = await post('user.channel.create', sn)
  deepEqual(await failure.json(), { code: 500, message: 'IM operation failed' })
  const socket = new WebSocket(`${baseUrl.replace('http:', 'ws:')}/v1/events`)
  await once(socket, 'open')
  const closed = once(socket, 'close')
  socket.send(JSON.stringify({ op: U.Opcode.IDENTIFY, body: { token: 'wrong' } }))
  equal((await closed)[0], 4004)
  const uploads = await api.createUpload(new File(['first'], 'a.txt'), new File(['second'], 'b.txt'))
  const http = client.std.http
  for (const [i, value] of ['first', 'second'].entries()) {
    ok(uploads[i].startsWith('internal:mock/self/_tmp/'))
    equal(await (await http(uploads[i].replace('internal:', 'satori:'))).text(), value)
  }
  bot.defineInternalRoute('/media', async req => {
    const partial = req.headers.get('range') === 'bytes=1-2'
    return new Response(partial ? 'bc' : req.query.get('size'), {
      status: partial ? 206 : 200,
      headers: { 'set-cookie': 'not-for-clients', ...partial && { 'content-range': 'bytes 1-2/3' } },
    })
  })
  const media = `${baseUrl}/v1/internal/mock/self/media`
  equal((await fetch(media)).status, 401)
  equal((await fetch(media, { headers, method: 'HEAD' })).status, 200)
  equal(await (await http('satori:mock/self/media?size=large')).text(), 'large')
  const range = await http('satori:mock/self/media', { headers: { range: 'bytes=1-2' } })
  equal(range.status, 206)
  equal(range.headers.get('content-range'), 'bytes 1-2/3')
  equal(range.headers.get('set-cookie'), null)
  equal(await range.text(), 'bc')
  bot.user = { id: '用户 1' }
  equal((await im.login('mock', bot.selfId).getLogin()).user.id, '用户 1')
})

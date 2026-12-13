import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import Database from '@cordisjs/database'
import Fs from '@cordisjs/fs'
import NodeFs from '@cordisjs/fs-node'
import Http from '@cordisjs/http'
import Server from '@cordisjs/server'
import Adapter from '@satoriapp/adapter-sap'
import IM from '@satoriapp/im'
import SQLite from '@satoriapp/im/sqlite'
import { parseInternalMediaPath } from '@satoriapp/protocol'
import SapServer from '@satoriapp/sap-server'
import Satori, { Bot } from '@satorijs/core'
import { normalize, text } from '@satorijs/element'
import { Context } from 'cordis'
import { WebSocket } from 'ws'

const token = 'local-sap-fixture'
const identity = { platform: 'example', selfId: 'one' }
const options = { timeout: 8000 }

class Platform extends Bot {
  static inject = ['satori']
  constructor(ctx, config) {
    super(ctx, config, 'example')
    this.user = { id: config.self }
    this.defineInternalRoute('/photo', req => new Response(req.query.get('id'), { headers: { 'Content-Type': 'image/jpeg' } }))
  }
  async connect() { this.online() }
  async getUser(id) { return { id, name: 'Alice', credential: 'private' } }
  async getFriendList(next) { return { data: [{ user: await this.getUser(next || 'a') }], ...(!next && { next: 'b' }) } }
  async createDirectChannel(id, guildId) { return { id, type: 1, parentId: guildId } }
  async getGuildMember() { return { roles: [{ id: 'editor', permissions: 1n << 60n }] } }
  async createMessage(id, content) {
    const message = { id: 'sent', user: this.user, createdAt: 2 ** 41, content: normalize(content).join('') }
    if (id === 'split') return [message, { id: 'second', user: this.user, createdAt: message.createdAt }]
    this.echo = () => this.dispatch(this.session({ type: 'message-created', channel: { id, type: 1 }, message }))
    if (this.beforeResponse) {
      this.echo()
      await this.beforeResponse
      // A sparse confirmation must not overwrite the authoritative echo.
      return [{ id: message.id, user: this.user, createdAt: message.createdAt }]
    }
    return [message]
  }
  async createUpload(...files) {
    return Promise.all(files.map(async file => `${file.name}:${file.type}:${(await file.bytes()).join(',')}`))
  }
  async deleteMessage() {}
}

async function host(t, mode = 'remote') {
  const directory = await mkdtemp(join(tmpdir(), 'sap-test-'))
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await ctx.use(Fs, { baseUrl: pathToFileURL(directory + sep).href })
  await ctx.use(NodeFs)
  await ctx.use(Database)
  await ctx.use(SQLite, { path: 'im.sqlite' })
  await ctx.use(Satori)
  const first = await ctx.use(Platform, { self: 'one' })
  const second = await ctx.use(Platform, { self: 'two' })
  await ctx.use(IM)
  if (mode === 'local') return { ctx, first, second }
  await ctx.use(Http)
  const server = await ctx.use(Server, { host: '127.0.0.1', port: 0 })
  const gateway = ctx.use(SapServer, { token })
  await gateway
  return { ctx, first, second, gateway, url: server.publicUrl + '/sap' }
}

function service(ctx) {
  const ready = Promise.withResolvers()
  const stopped = Promise.withResolvers()
  ctx.inject(['im'], scope => {
    ready.resolve(scope.im)
    scope.effect(() => () => stopped.resolve())
  })
  return { ready: ready.promise, stopped: stopped.promise }
}

async function remote(ctx, baseUrl) {
  const scope = ctx.isolate('im')
  const client = service(scope)
  await scope.use(Adapter, { baseUrl, token, retryInterval: 30 })
  return { scope, im: await client.ready, stopped: client.stopped }
}

for (const mode of ['local', 'remote']) {
  async function provider(t) {
    const { ctx, first, second, url } = await host(t, mode)
    const { scope, im } = url ? await remote(ctx, url) : { scope: ctx, im: ctx.get('im') }
    const [one, two] = await im.getLoginList()
    return { scope, im, first, second, a: im.as({ sn: one.sn }), b: im.as(two) }
  }

  test(`${mode}: resource identity, cursor and error semantics`, options, async t => {
    const { a } = await provider(t)
    const contacts = await a.getFriendList()
    assert.equal((await a.getFriendList(contacts.next)).data[0].user.id, 'b')
    assert.equal((await a.getGuildMember('team', 'a')).roles[0].permissions, 1n << 60n)
    await a.createMessage('split', 'part one')
    const latest = await a.getMessageList('split', undefined, 'before', 1)
    const previous = await a.getMessageList('split', latest.next, 'before', 1)
    assert.deepEqual([latest.data[0].content, previous.data[0].content], ['', 'part one'])
    assert.ok(BigInt(latest.data[0].seq) > BigInt(Number.MAX_SAFE_INTEGER))
    await assert.rejects(a.readMessage('split', '123'), { code: 'unknown_message' })
    await assert.rejects(a.getMessageList('split', 'bad'), { code: 'invalid_cursor' })
    await assert.rejects(a.pinConversation('elsewhere', true), { code: 'unknown_channel' })
    await assert.rejects(a.getGuild('missing'), { code: 'unsupported' })
  })

  test(`${mode}: two logins keep separate histories when echoes arrive on either side of confirmation`, options, async t => {
    const { scope, im, first, second, a, b } = await provider(t)
    const { id } = await a.createDirectChannel('room/1', 'team')
    assert.equal((await b.createDirectChannel(id, 'team')).parentId, 'team')
    const created = []
    scope.on('im/message-created', event => created.push([event.login.user.id, event.message.uid]))
    const early = Promise.withResolvers()
    scope.once('im/message-created', early.resolve)
    first.beforeResponse = early.promise
    const [sent] = await a.createMessage(id, [text('Hello <peer>')])
    const late = Promise.withResolvers()
    scope.once('im/message-created', late.resolve)
    const [other] = await b.createMessage(id, 'other')
    await late.promise
    second.echo()
    const read = Promise.withResolvers()
    scope.once('im/message-read', read.resolve)
    await b.readMessage(id, other.seq)
    assert.equal((await read.promise).message.channelId, 'room/1')
    assert.deepEqual(created, [['one', sent.uid], ['two', other.uid]])
    assert.notEqual(sent.uid, other.uid)
    assert.equal(sent.content, 'Hello &lt;peer&gt;')
    await a.pinConversation(id, true)
    const { data } = await im.getConversationList()
    assert.deepEqual(data.map(item => [item.login.user.id, item.conversation.pinned]).sort(), [['one', true], ['two', false]])
    await a.deleteMessage(id, sent.id)
    assert.deepEqual((await a.getMessageList(id)).data, [])
    assert.deepEqual((await b.getMessageList(id)).data.map(m => m.content), ['other'])
  })
}

test('forwarding carries ordered uploads and ranged media without exposing a cache file', options, async t => {
  const { ctx, url } = await host(t)
  const relay = await remote(ctx, url)
  const secret = 'relay-token'
  await relay.scope.use(SapServer, { token: secret, path: '/relay' })
  const client = new Context()
  t.after(() => client.fiber.dispose())
  await client.use(Http)
  const { ready } = service(client)
  await client.use(Adapter, { baseUrl: new URL('/relay', url).href, token: secret })
  const im = await ready
  const files = [new File([Uint8Array.of(0, 255)], 'first.png', { type: 'image/png' }), new File(['a'], 'two.txt', { type: 'text/plain' })]
  assert.deepEqual(await im.as(identity).createUpload(...files), ['first.png:image/png:0,255', 'two.txt:text/plain:97'])
  const media = parseInternalMediaPath('/media/internal/example/one/photo', '?id=foo%2Fbar')
  const full = await im.openMedia(media)
  assert.equal(await new Response(full.stream).text(), 'foo/bar')
  const partial = await im.openMedia(media, 'bytes=4-6')
  assert.deepEqual([partial.status, partial.contentRange, await new Response(partial.stream).text()], [206, 'bytes 4-6/7', 'bar'])
  const result = await fetch(new URL('/relay/v1/internal/example/one/photo?id=foo%2Fbar', url), {
    method: 'HEAD', headers: { Authorization: 'Bearer ' + token },
  })
  assert.equal(result.status, 401)
})

test('revoking SAP leaves IM running; reconnect reads current state without replaying a send', options, async t => {
  const { ctx, gateway, url } = await host(t)
  const { scope, im, stopped } = await remote(ctx, url)
  const native = ctx.get('im').as(identity)
  await gateway.dispose()
  await stopped
  await assert.rejects(async () => im.as(identity).createMessage('room', 'stale'))
  await native.createMessage('room', 'stored while offline')
  const events = []
  scope.on('im/message-created', event => events.push(event.message.content))
  const { ready } = service(scope)
  await ctx.use(SapServer, { token })
  const fresh = await ready
  const view = fresh.as(identity)
  assert.deepEqual((await view.getMessageList('room')).data.map(row => row.content), ['stored while offline'])
  const barrier = Promise.withResolvers()
  scope.once('im/conversation-updated', barrier.resolve)
  await view.pinConversation('room', true)
  await barrier.promise
  assert.deepEqual(events, [])
})

test('the SAP endpoint authorizes HTTP, media and WS and exposes only protocol resources', options, async t => {
  const { url } = await host(t)
  const post = (name, body, headers = {}) => fetch(`${url}/v1/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...headers }, body: JSON.stringify(body),
  })
  assert.equal((await post('login.list', {}, { Authorization: 'Bearer bad' })).status, 401)
  assert.equal((await post('config.snapshot', {})).status, 404)
  const users = await post('user.get', { user_id: 'alice' }, { 'Satori-Platform': 'example', 'Satori-User-ID': 'one' })
  assert.deepEqual(await users.json(), { id: 'alice', name: 'Alice' })
  const ws = new WebSocket(url.replace('http:', 'ws:') + '/v1/events')
  t.after(() => ws.terminate())
  await once(ws, 'open')
  const closed = once(ws, 'close')
  ws.send(JSON.stringify({ op: 3, body: { token: 'wrong' } }))
  assert.equal((await closed)[0], 1008)
})

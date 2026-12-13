import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import Database from '@cordisjs/database'
import Fs from '@cordisjs/fs'
import NodeFs from '@cordisjs/fs-node'
import IM from '@satoriapp/im'
import SQLite from '@satoriapp/im/sqlite'
import Satori, { Bot } from '@satorijs/core'
import { Context } from 'cordis'

class Platform extends Bot {
  static inject = ['satori']
  constructor(ctx, config) {
    super(ctx, config, config.adapter)
    this.platform = 'example'
    this.user = { id: config.self, credential: 'private' }
  }

  async connect() {
    this.online()
    if (this.config.buffered) this.receive()
  }
  async createDirectChannel(userId) { return { id: userId, type: 1 } }
  async createMessage(channelId, content) {
    if (content === 'refused') throw new Error('Refused by platform')
    return [{ id: 'out', content, createdAt: 100 }]
  }

  receive() {
    this.dispatch(this.session({
      type: 'message-created', channel: { id: 'room', type: 0 },
      user: { id: 'peer' }, member: { nick: 'Alice' }, guild: { id: 'guild' },
      message: { id: 'same', content: this.selfId, createdAt: 200 },
    }))
  }
}

async function headless(t) {
  const directory = await mkdtemp(join(tmpdir(), 'satori-im-'))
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
  return ctx
}

test('a headless direct conversation survives adapter replacement and offline restart', { timeout: 5000 }, async t => {
  const ctx = await headless(t)
  const first = ctx.use(Platform, { adapter: 'first', self: 'me' })
  await first
  const provider = ctx.use(IM)
  await provider
  const im = ctx.get('im')
  const [login] = await im.getLoginList()
  assert.equal(login.user.credential, undefined)
  const view = im.as(login)
  const channel = await view.createDirectChannel('peer')
  const [sent] = await view.createMessage(channel.id, 'hello')
  assert.deepEqual([sent.user.id, sent.channelId], ['me', 'peer'])
  await assert.rejects(view.createMessage(channel.id, 'refused'), /Refused/)
  await first.dispose()
  const replacement = ctx.use(Platform, { adapter: 'second', self: 'me' })
  await replacement
  const [current] = await im.getLoginList()
  assert.deepEqual((await im.as({ sn: current.sn }).getMessageList(channel.id)).data.map(m => m.uid), [sent.uid])
  await view.pinConversation(channel.id, true)
  await replacement.dispose()
  await provider.dispose()
  await ctx.use(IM)
  const offline = ctx.get('im')
  const { data: [entry] } = await offline.getConversationList()
  assert.equal(entry.conversation.pinned, true)
  assert.deepEqual((await offline.as(entry.login).getMessageList('peer')).data.map(m => m.id), ['out'])
})

test('a prefetched send is announced once even after an early echo and IM restart', { timeout: 5000 }, async t => {
  const seen = Promise.withResolvers()
  const barrier = Promise.withResolvers()
  t.after(() => { seen.resolve(); barrier.resolve() })
  const ctx = await headless(t)
  class Prefetched extends Platform {
    async getMessageList(_channel, next) {
      return next ? { data: [] } : {
        data: [{ id: 'prefetched', user: this.user, content: 'history', createdAt: 100 }], next: 'end',
      }
    }
    replay(id, content) {
      this.dispatch(this.session({
        type: 'message-created', channel: { id: 'peer', type: 1 },
        message: { id, user: this.user, content, createdAt: id === 'prefetched' ? 100 : 101 },
      }))
    }
    async createMessage(_channelId, content) {
      const message = { id: 'prefetched', user: this.user, content: '', createdAt: 100 }
      if (content === 'early echo') {
        this.replay('prefetched', '<file src="internal:test/authoritative"/>')
        await seen.promise
      }
      return [message]
    }
  }
  const bot = await ctx.use(Prefetched, { adapter: 'cache', self: 'me' })
  const provider = ctx.use(IM)
  await provider
  const view = ctx.get('im').as({ platform: 'example', selfId: 'me' })
  await view.createDirectChannel('peer')
  const [cached] = (await view.getMessageList('peer')).data
  assert.equal(cached.id, 'prefetched')
  const events = []
  ctx.on('im/message-created', event => {
    events.push(event.message.id)
    if (event.message.id === 'prefetched') seen.resolve()
    if (event.message.id === 'barrier') barrier.resolve()
  })
  const [sent] = await view.createMessage('peer', 'early echo')
  assert.equal(sent.content, '')
  await provider.dispose()
  await ctx.use(IM)
  bot.replay('prefetched', 'late echo')
  bot.replay('barrier', 'barrier')
  await barrier.promise
  const [repeated] = await ctx.get('im').as({ platform: 'example', selfId: 'me' }).createMessage('peer', 'repeat')
  assert.deepEqual([sent.uid, repeated.uid], [cached.uid, cached.uid])
  assert.deepEqual(events, ['prefetched', 'barrier'])
})

test('reading or hiding messages in an unlisted channel does not open a conversation', async t => {
  const ctx = await headless(t)
  class History extends Platform {
    async getMessageList(id, next) {
      return next ? { data: [] } : { data: [{ id: 'archived', user: { id: 'peer' }, content: id, createdAt: 100 }], next: 'end' }
    }
  }
  await ctx.use(History, { adapter: 'archive', self: 'me' })
  const provider = ctx.use(IM)
  await provider
  const im = ctx.get('im')
  const view = im.as({ platform: 'example', selfId: 'me' })
  const { data: [item] } = await view.getMessageList('other')
  assert.equal((await view.readMessage('other', item.seq)).unreadCount, 0)
  await view.hideMessage('other', item.id)
  await provider.dispose()
  await ctx.use(IM)
  assert.deepEqual((await ctx.get('im').getConversationList()).data, [])
})

test('identical platform messages are observed and read independently per Login, in the owning IM realm', { timeout: 5000 }, async t => {
  const ctx = await headless(t)
  const scope = ctx.isolate('im')
  await scope.use(IM)
  const leaked = []
  ctx.on('im/message-created', event => leaked.push(event.message.id))
  const im = scope.get('im')
  async function receive(self) {
    const seen = Promise.withResolvers()
    scope.once('im/message-created', seen.resolve)
    await ctx.use(Platform, { adapter: 'example', self, buffered: true })
    return seen.promise
  }
  const a = await receive('a')
  const b = await receive('b')
  assert.deepEqual([a.channel.id, a.user.id, a.member.nick, a.guild.id], ['room', 'peer', 'Alice', 'guild'])
  assert.deepEqual(leaked, [])
  const read = Promise.withResolvers()
  scope.once('im/message-read', read.resolve)
  await im.as(a.login).readMessage(a.channel.id, a.message.seq)
  assert.equal((await read.promise).user.id, 'a')
  const { data } = await im.getConversationList()
  assert.deepEqual(data.map(row => [row.login.user.id, row.message.content, row.unreadCount]).sort(), [['a', 'a', 0], ['b', 'b', 1]])
  await assert.rejects(im.as(b.login).deleteMessage('room', b.message.id), /cannot delete/)
  assert.deepEqual((await im.as(b.login).getMessageList('room')).data.map(m => m.id), ['same'])
  await im.as(b.login).hideMessage('room', b.message.id)
  assert.deepEqual((await im.as(a.login).getMessageList('room')).data.map(m => m.id), ['same'])
  assert.deepEqual((await im.as(b.login).getMessageList('room')).data, [])
})

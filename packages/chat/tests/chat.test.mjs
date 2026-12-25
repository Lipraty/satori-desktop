import Database from '@cordisjs/database'
import SQLite from '@cordisjs/database-sqlite'
import Fs from '@cordisjs/fs'
import Http from '@cordisjs/http'
import Chat from '@satoriapp/chat'
import IM from '@satoriapp/im'
import Rpc from '@satoriapp/rpc'
import Satori, { Bot, Context } from '@satorijs/core'
import { deepEqual, match, rejects, throws } from 'node:assert/strict'
import { test } from 'node:test'

async function setup(t) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  for (const plugin of [Fs, Database, Http, Satori, Rpc]) await ctx.use(plugin)
  await ctx.use(SQLite, { path: ':memory:' })
  await ctx.use(IM)
  await ctx.use(Chat)
  const bots = ['self', 'other'].map(id => {
    const bot = new Bot(ctx, {}, 'mock')
    bot.user = { id }
    bot.online()
    return bot
  })
  return { rpc: ctx.rpc, im: ctx.im, bots }
}

const address = ['mock', 'self', 'room']

test('A Login never follows a Bot into another account, including across an awaited history page', async t => {
  const { im, bots: [bot, replacement] } = await setup(t)
  const login = im.login('mock', 'self')
  const started = Promise.withResolvers(), page = Promise.withResolvers()
  bot.getMessageList = () => {
    started.resolve()
    return page.promise
  }
  const reading = login.getMessageList('room')
  await started.promise
  bot.user = { id: 'changed' }
  page.resolve({ data: [{ id: 'private' }] })
  await rejects(reading, /Login not found/)
  await rejects(login.getLogin(), /Login not found/)
  bot.offline()
  deepEqual((await im.login('mock', 'changed').getMessageList('room')).data, [])
  replacement.user = { id: 'self' }
  deepEqual((await login.getLogin()).sn, replacement.sn)
})

test('Chat delivers every native message to the subscribed login and channel only', async t => {
  const { rpc, bots: [bot, other] } = await setup(t)
  const guest = { local: false, crossOrigin: false, authenticated: true }
  throws(() => rpc.invoke('im.watchMessages', address, undefined, guest), { status: 403 })
  const events = rpc.call('im.watchMessages', ...address)[Symbol.asyncIterator]()
  deepEqual((await events.next()).value, [])
  function create(bot, channelId, id) {
    bot.dispatch(bot.session({
      type: 'message-created', channel: { id: channelId, type: 0 }, user: { id: 'alice' },
      message: { id, content: id },
    }))
  }
  create(other, 'room', 'another login')
  create(bot, 'elsewhere', 'another channel')
  create(bot, 'room', 'first')
  create(bot, 'room', 'second')
  const { value } = await events.next()
  deepEqual(value.map(event => event.message.content), ['first', 'second'])
  const page = await rpc.call('im.getMessageList', ...address, undefined, 'before', 2, 'asc')
  deepEqual(value.map(event => event.message.seq), page.data.map(row => row.seq))
  match(value[0].message.seq, /^\d+$/)
  for (const type of ['message-updated', 'message-deleted']) {
    bot.dispatch(bot.session({ type, channel: { id: 'room' }, message: { id: 'first' } }))
  }
  deepEqual((await events.next()).value.map(event => event.type), ['message-updated', 'message-deleted'])
  await events.return()
})

test('Chat sends literal text with quote and upload, never promoting a receipt into history', async t => {
  const { rpc, bots: [bot] } = await setup(t)
  bot.createUpload = async file => {
    deepEqual([file.name, file.type, await file.text()], ['a.txt', 'text/plain', 'data'])
    return ['internal:mock/self/_tmp/a']
  }
  const sent = []
  bot.createMessage = async (id, elements) => {
    sent.push([id, elements.map(({ type, attrs }) => [type, attrs])])
    return [{ id: 'receipt' }]
  }
  await rpc.call('im.createMessage', ...address, '<at id="u"/>', 'original', [
    { name: 'a.txt', type: 'text/plain', data: new TextEncoder().encode('data').buffer },
  ])
  deepEqual(sent, [['room', [
    ['quote', { id: 'original' }],
    ['text', { content: '<at id="u"/>' }],
    ['file', { title: 'a.txt', src: 'internal:mock/self/_tmp/a' }],
  ]]])
  deepEqual((await rpc.call('im.getMessageList', ...address)).data, [])
})

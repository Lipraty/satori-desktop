import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SapError } from '@satoriapp/protocol'
import { Rpc, runCall } from '@satoriapp/rpc'
import { Context } from 'cordis'
import Chat from '../src/index.ts'
import Person from '../src/person.ts'

const login = (sn, id) => ({ sn, adapter: 'fixture', platform: 'test', status: 1, user: { id }, features: ['friend.list'] })
const channel = id => ({ id, type: 1, name: id })
const conversation = (account, room) => ({ login: account, channel: room, conversation: { pinned: false }, unreadCount: 0 })

test('chat and person preserve changes received while their initial IM snapshots are pending', async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const rpc = await root.use(Rpc)
  const loginSnapshot = Promise.withResolvers()
  const conversationSnapshot = Promise.withResolvers()
  root.provide('im', {
    getLoginList: () => loginSnapshot.promise,
    getConversationList: () => conversationSnapshot.promise,
  })
  await Promise.all([root.use(Chat), root.use(Person)])

  const logins = rpc.call('login.list', { watch: true })[Symbol.asyncIterator]()
  const rooms = rpc.call('conversation.list', { watch: true })[Symbol.asyncIterator]()
  const status = rpc.call('im.status', { watch: true })[Symbol.asyncIterator]()
  const first = login(1, 'self')
  const removed = login(2, 'removed')
  const updated = { ...first, user: { id: 'self', name: 'Updated account' } }
  root.emit('im/login-updated', { login: updated })
  root.emit('im/login-removed', { login: removed })
  root.emit('im/conversation-updated', conversation(updated, { ...channel('shared'), name: 'Updated room' }))
  root.emit('im/conversation-updated', conversation(updated, channel('new-room')))
  loginSnapshot.resolve([first, removed])
  conversationSnapshot.resolve({ data: [conversation(first, channel('shared')), conversation(first, channel('other'))] })

  assert.deepEqual((await logins.next()).value.map(item => [item.user.id, item.user.name]), [['self', 'Updated account']])
  assert.deepEqual((await rooms.next()).value.map(item => [item.channel_id, item.name]).sort(), [
    ['new-room', 'new-room'], ['other', 'other'], ['shared', 'Updated room'],
  ])
  assert.equal((await status.next()).value.connection.status, 'ready')
  const offline = { ...updated, status: 0 }
  root.emit('im/login-updated', { login: offline })
  root.emit('im/conversation-updated', conversation(offline, channel('shared')))
  assert.equal((await logins.next()).value[0].status, 0)
  assert.equal((await status.next()).value.connection.status, 'offline')
  assert.equal((await rooms.next()).value.find(item => item.channel_id === 'shared').status, 'offline')
})

test('a transient snapshot failure does not disable Chat on a healthy event connection', async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const rpc = await root.use(Rpc)
  const loading = Promise.withResolvers()
  const account = login(1, 'me')
  const initial = { data: [conversation(account, channel('room'))] }
  let snapshot = loading.promise
  root.provide('im', { getLoginList: async () => [account], getConversationList: () => snapshot })
  await root.use(Chat)
  const read = () => runCall(rpc, 'conversation.list', undefined, new AbortController())
  const first = read()
  loading.reject(new SapError('unavailable'))
  await assert.rejects(first, { code: 'unavailable' })
  snapshot = Promise.resolve(initial)
  assert.deepEqual((await read()).map(item => item.channel_id), ['room'])
})

test('chat and person work independently without WebUI and their routes follow IM lifetime', async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const rpc = await root.use(Rpc)
  const account = login(1, 'self')
  account.user.credential = 'private'
  const privateMessage = {
    id: 'message', uid: '1', seq: '1', channelId: 'shared', createdAt: 1,
    user: { id: 'friend', isBot: true, credential: 'private' }, content: 'Hello', dead: false, syncFlag: 3,
    member: { roles: [{ permissions: 1n }] },
  }
  const owner = root.use(ctx => {
    ctx.provide('im', {
      getLoginList: async () => [account],
      getConversationList: async () => ({ data: [conversation(account, channel('shared'))] }),
      as: () => ({
        async createDirectChannel(id) { return { ...channel(id), internal: 1n } },
        async getFriendList() { return { data: [{ user: { id: 'friend', credential: 'private' } }] } },
        async getMessageList() { return { data: [privateMessage], prev: 'older' } },
      }),
    })
  })
  await owner
  const chat = root.use(Chat)
  await chat
  const request = { login: { sn: 1 }, body: { user_id: 'friend' } }
  const chatResult = await rpc.call('chat.user.channel.create', request)
  assert.equal(chatResult.body.id, 'friend')
  const [{ conversation_id }] = await rpc.call('conversation.list')
  const page = await rpc.call('message.list', { conversation_id, direction: 'around', next: '1' })
  assert.equal(page.has_more, true)
  const events = []
  rpc.on('message-created', event => events.push(event))
  root.emit('im/message-created', { login: account, channel: channel('shared'), message: privateMessage, user: privateMessage.user })
  assert.deepEqual(events.map(event => [event.conversation_id, event.message.channel_id]), [[conversation_id, 'shared']])
  const accounts = await rpc.call('chat.login.list')
  await root.use(Person)
  await chat.dispose()
  const friends = await rpc.call('friend.list', { login: request.login, body: {} })
  assert.deepEqual(friends.data, [{ user: { id: 'friend' } }])
  assert.deepEqual(await rpc.call('user.channel.create', request), chatResult)
  assert.doesNotMatch(JSON.stringify([chatResult, page, events, accounts, await rpc.call('login.list')]), /private|member|internal/)
  await owner.dispose()
  await assert.rejects(rpc.call('user.channel.create', request), /Unknown RPC route/)
})

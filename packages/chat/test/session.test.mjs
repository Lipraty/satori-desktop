import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { Rpc } from '@satoriapp/rpc'
import { Context } from 'cordis'
import { effectScope } from 'vue'
import Chat from '../src/index.ts'
import { useChatSession } from '../ui/composables/useChatSession.ts'

const account = { sn: 1, platform: 'test', adapter: 'fixture', status: 1, user: { id: 'self' }, features: [] }
const channel = id => ({ id, name: id, type: 1 })
const conversation = (id, login = account) => ({ login, channel: channel(id), conversation: { pinned: false }, unreadCount: 0 })
const message = (id, seq, room = 'inbox', user = account.user) => ({
  id, uid: id, seq, channelId: room, createdAt: 1_750_000_000_000 + Number(seq), user, content: id, dead: false, syncFlag: 3,
})

async function openSession(t, { rooms = ['inbox'], getMessageList = async () => ({ data: [] }), createMessage, createUpload } = {}) {
  const root = new Context()
  const rpc = await root.use(Rpc)
  root.provide('im', {
    getLoginList: async () => [account],
    getConversationList: async () => ({ data: rooms.map(id => conversation(id)) }),
    as: () => ({ getMessageList, createMessage, createUpload }),
  })
  await root.use(Chat)
  const summaries = await rpc.call('conversation.list')
  const scope = effectScope()
  const session = scope.run(() => useChatSession(rpc))
  t.after(async () => { scope.stop(); await root.fiber.dispose() })
  await setImmediate()
  return {
    session,
    ids: Object.fromEntries(summaries.map(row => [row.channel_id, row.conversation_id])),
    emit: (name, row) => root.emit(`im/${name}`, { login: account, channel: channel(row.channelId), message: row }),
    connection: (id, status) => root.emit('im/conversation-updated', conversation(id, { ...account, status })),
    reload: async () => {
      const session = scope.run(() => useChatSession(rpc))
      await setImmediate()
      return session
    },
  }
}

for (const eventFirst of [true, false]) {
  test(`a send renders one confirmed message when the ${eventFirst ? 'echo' : 'result'} arrives first`, async t => {
    const entered = Promise.withResolvers()
    const result = Promise.withResolvers()
    let sends = 0
    const { session, emit } = await openSession(t, {
      async createMessage() { sends++; entered.resolve(); return result.promise },
    })
    const confirmed = message('confirmed', '8')
    const unrelated = { ...message('other-device', '7'), content: confirmed.content }
    session.draft.value = confirmed.content
    const sending = session.send()
    await entered.promise
    assert.deepEqual(session.messages.value.map(row => [row.id, row.content]), [[undefined, confirmed.content]])
    if (eventFirst) {
      emit('message-created', confirmed)
      emit('message-created', unrelated)
      assert.deepEqual(session.messages.value.map(row => row.id), [undefined])
    }
    result.resolve([confirmed])
    await sending
    if (!eventFirst) {
      emit('message-created', confirmed)
      emit('message-created', unrelated)
    }
    assert.deepEqual(session.messages.value.map(row => row.id), ['other-device', 'confirmed'])
    assert.equal(sends, 1)
  })
}

test('a platform rejection keeps the pending content only in the initiating timeline', async t => {
  const uploading = Promise.withResolvers()
  const upload = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const confirmation = Promise.withResolvers()
  const { session, ids, reload } = await openSession(t, {
    rooms: ['inbox', 'other'],
    createUpload() { uploading.resolve(); return upload.promise },
    createMessage() { entered.resolve(); return confirmation.promise },
  })
  session.draft.value = 'unsent message'
  session.addFiles([new File(['text file'], 'sample.txt', { type: 'text/plain' })])
  const sending = session.send()
  await uploading.promise
  assert.deepEqual(session.messages.value.map(row => [row.content, row.attachments]), [['unsent message', ['sample.txt']]])
  upload.resolve(['internal:test/self/files/sample.txt'])
  await entered.promise
  session.selectChannel(ids.other)
  confirmation.reject(new Error('send rejected'))
  await sending
  assert.deepEqual(session.messages.value, [])
  session.selectChannel(ids.inbox)
  assert.deepEqual(session.messages.value.map(row => [row.content, row.error]), [['unsent message', 'send rejected']])
  assert.deepEqual((await reload()).messages.value, [])
})

test('draft edits made during submission survive after selecting another conversation', async t => {
  const sent = Promise.withResolvers()
  const accepted = Promise.withResolvers()
  const { session, ids } = await openSession(t, {
    rooms: ['first', 'second'],
    createUpload: async () => ['internal:test/self/files/sample.txt'],
    createMessage(id) { sent.resolve(id); return accepted.promise },
  })
  const file = new File(['text file'], 'sample.txt', { type: 'text/plain' })
  session.draft.value = 'first draft'
  session.addFiles([file])
  session.replyToMessage({ id: 'original', user: { name: 'Alice' } }, 'Original reply')
  const sending = session.send()
  session.draft.value = 'next draft'
  session.removeFile(0)
  session.addFiles([file])
  session.replyToMessage({ id: 'changed', user: { name: 'Bob' } }, 'New reply')
  assert.equal(await sent.promise, 'first')
  session.selectChannel(ids.second)
  session.draft.value = 'unrelated draft'
  accepted.resolve([message('sent', '1', 'first')])
  await sending

  assert.equal(session.draft.value, 'unrelated draft')
  assert.deepEqual(session.messages.value, [])
  session.selectChannel(ids.first)
  assert.deepEqual([session.draft.value, session.attachments.value.map(file => file.name), session.reply.value.id],
    ['next draft', ['sample.txt'], 'changed'])
})

test('a disjoint reconnect page fills the middle before continuing older history', async t => {
  const pages = new Map([
    [undefined, { data: [message('recent', '3')], next: 'older' }],
    ['older', { data: [message('earlier', '2')], next: 'deep' }],
    ['gap', { data: [message('recent', '3'), message('missed', '4')], next: 'older' }],
    ['deep', { data: [message('first', '1')] }],
  ])
  const { session, connection } = await openSession(t, { getMessageList: async (_, cursor) => pages.get(cursor) })
  session.loadOlder()
  await setImmediate()
  connection('inbox', 0)
  await setImmediate()
  pages.set(undefined, { data: [message('latest', '5')], next: 'gap' })
  connection('inbox', 1)
  await setImmediate()
  session.loadOlder()
  await setImmediate()
  session.loadOlder()
  await setImmediate()
  assert.deepEqual(session.messages.value.map(row => row.id), ['first', 'earlier', 'recent', 'missed', 'latest'])
})

test('a reconnect refresh preserves the older cursor and does not resurrect messages deleted during the refresh', async t => {
  const pages = []
  const requests = []
  const { session, emit, connection } = await openSession(t, {
    getMessageList(_id, cursor) {
      requests.push(cursor)
      const pending = Promise.withResolvers()
      pages.push(pending)
      return pending.promise
    },
  })
  const latest = message('latest', '12')
  const previous = message('previous', '6')
  pages[0].resolve({ data: [latest], next: 'gap', error: 'History was interrupted' })
  await setImmediate()
  assert.equal(session.historyError.value, 'History was interrupted')

  session.loadOlder()
  await setImmediate()
  pages[1].resolve({ data: [previous], next: 'deep' })
  await setImmediate()
  assert.equal(session.historyError.value, '')

  connection('inbox', 0)
  await setImmediate()
  connection('inbox', 1)
  await setImmediate()
  emit('message-deleted', latest)
  pages[2].resolve({ data: [latest], next: 'shallow' })
  await setImmediate()
  assert.deepEqual(session.messages.value.map(row => row.id), ['previous'])

  session.loadOlder()
  await setImmediate()
  assert.equal(requests[3], 'deep')
  pages[3].resolve({ data: [], next: null })
})

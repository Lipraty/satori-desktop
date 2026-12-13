import Http from '@cordisjs/http'
import CrossgramQqntBot from '@satoriapp/adapter-crossgram-qqnt'
import Satori, { Context } from '@satorijs/core'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const channelId = '701'

async function startBot(t, handle) {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  root.on('http/fetch', (url, init) => url.pathname === '/v1/status' ? Response.json({ ready: false }) : handle(url, init))
  await root.use(Http)
  await root.use(Satori)
  return root.use(CrossgramQqntBot)
}

async function historyFixture(t, { count, seqOffset, cacheSize }) {
  const messages = Array.from({ length: count }, (_, index) => ({
    id: `message+${index + 1}`,
    msgSeq: seqOffset === undefined ? undefined : String(seqOffset + BigInt(index + 1)),
    timestamp: seqOffset === undefined ? index + 1 : 100,
    conversationId: channelId,
    senderId: 'u_sender',
    parts: [],
  }))
  const bot = await startBot(t, ({ pathname, searchParams }, init) => {
    if (pathname === '/v1/messages/get') {
      const { messageId } = JSON.parse(init.body)
      const message = messages.find(row => row.id === messageId)
      return message ? Response.json(message) : new Response(null, { status: 404 })
    }
    if (pathname !== `/v1/conversations/${channelId}/history`) return new Response(null, { status: 404 })
    const { afterId, beforeSeq, beforeId, latest, limit } = Object.fromEntries(searchParams)
    if (beforeSeq) {
      const older = messages.filter(message => BigInt(message.msgSeq) <= BigInt(beforeSeq)).slice(-Number(limit))
      return Response.json({ messages: older }) // Sequence endpoint never returns nextCursor.
    }
    const anchor = afterId ?? beforeId
    if (anchor) {
      const index = messages.findIndex(message => message.id === anchor)
      if (index === -1) return new Response(null, { status: 404 })
      const page = afterId ? messages.slice(index + 1, index + 1 + Number(limit)) : messages.slice(Math.max(0, index - Number(limit)), index)
      return Response.json({ messages: page, nextCursor: page.length === Number(limit) ? page.at(-1).id : undefined })
    }
    if (latest !== '1') return new Response(null, { status: 400 })
    const page = messages.slice(-Math.min(Number(limit), cacheSize ?? Infinity))
    // The native page is ascending; the bridge's raw cursor points to its newest row.
    return Response.json({ messages: page, nextCursor: cacheSize === undefined ? page.at(-1).id : undefined })
  })
  return { bot, messages }
}

const ids = messages => messages.map(message => message.id)

test('uses an exclusive decimal sequence cursor to fetch 50 older rows without overlap', async t => {
  const seqOffset = 2n ** 53n
  const { bot, messages } = await historyFixture(t, { count: 100, seqOffset })
  const latest = await bot.getMessageList(channelId)
  assert.deepEqual(ids(latest.data), ids(messages.slice(50)))

  const older = await bot.getMessageList(channelId, latest.next)
  assert.deepEqual(ids(older.data), ids(messages.slice(0, 50)))
})

test('paginates a cursorless initial cache slice by oldest ID when sequences are absent', async t => {
  const { bot, messages } = await historyFixture(t, { count: 85, cacheSize: 35 })
  const latest = await bot.getMessageList(channelId, undefined, 'before', 50, 'desc')
  assert.deepEqual(ids(latest.data), ids(messages.slice(50)).reverse())

  const older = await bot.getMessageList(channelId, latest.next, 'before', 50, 'desc')
  assert.deepEqual(ids(older.data), ids(messages.slice(0, 50)).reverse())
})

test('a descending around page can continue at both ends', async t => {
  const { bot, messages } = await historyFixture(t, { count: 9, seqOffset: 0n })
  const around = await bot.getMessageList(channelId, messages[4].id, 'around', 5, 'desc')
  assert.deepEqual(ids(around.data), ['message+7', 'message+6', 'message+5', 'message+4', 'message+3'])

  const older = await bot.getMessageList(channelId, around.prev, 'before', 2)
  assert.deepEqual([ids(older.data), older.next], [['message+1', 'message+2'], undefined])
  const newer = await bot.getMessageList(channelId, around.next, 'after', 2, 'desc')
  assert.deepEqual(ids(newer.data), ['message+9', 'message+8'])
  const empty = await bot.getMessageList(channelId, newer.next, 'after', 2)
  assert.deepEqual([ids(empty.data), empty.next], [[], undefined])

  const forward = await bot.getMessageList(channelId, messages[0].id, 'after', 2)
  assert.deepEqual(ids(forward.data), ['message+2', 'message+3'])
})

test('history errors preserve the upstream HTTP status without exposing the response body', async t => {
  const bot = await startBot(t, () => new Response('private upstream error', { status: 503 }))
  await assert.rejects(bot.getMessageList(channelId), {
    status: 503, message: 'QQNT bridge GET conversations failed (503)',
  })
})

test('malformed successful history JSON does not leak upstream response text', async t => {
  const bot = await startBot(t, () => new Response('private upstream payload', {
    headers: { 'content-type': 'application/json' },
  }))
  await assert.rejects(bot.getMessageList(channelId), error => {
    assert.deepEqual([error.status, error.message, error.cause],
      [200, 'QQNT bridge GET conversations could not decode JSON (200)', undefined])
    return true
  })
})

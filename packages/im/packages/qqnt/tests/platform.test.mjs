import Http from '@cordisjs/http'
import Satori, { Context, select } from '@satorijs/core'
import QQNTBot, { adaptSession } from '@satoriapp/adapter-crossgram-qqnt'
import QQNTPlatform from '@satoriapp/platform-qqnt'
import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'

test('QQNT Platform preserves one native notice across events, reads and send receipts', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.use(Http)
  await ctx.use(Satori)
  const bot = new QQNTPlatform(ctx, {})
  bot.user = { id: 'self' }
  ok(bot instanceof QQNTBot)
  equal(bot.sid, 'qqnt:self')
  equal(ctx.bots.length, 1)
  const conversation = { id: '123', kind: 'group', title: 'Group' }
  const serviceAction = {
    type: 'members-joined', text: 'Alice invited Bob & Carol', actor: { id: 'alice' }, members: [{ id: 'bob' }, { id: 'carol' }],
  }
  const message = { id: 'notice', timestamp: 123, senderId: 'bob', conversationId: '123', serviceAction, parts: [] }
  const events = []
  ctx.on('internal/session', session => events.push(session))
  adaptSession(bot, { type: 'message', conversation, message })
  deepEqual(events.map(s => s.type), ['internal', 'guild-member-added', 'guild-member-added', 'message-created'])
  const session = events.at(-1)
  deepEqual(session.qqnt.message.serviceAction, serviceAction)
  const [system] = select(session.content, 'system')
  equal(system.attrs.id, message.id)
  equal(system.attrs.kind, 'members-joined')
  equal(system.toString(true), serviceAction.text)
  bot.internal.getMessage = async () => message
  bot.internal.getHistory = async () => ({ messages: [message] })
  bot.internal.sendPoke = async () => ({ count: 1, message: { ...message, serviceAction: { type: 'custom', text: 'Poke' } } })
  equal((await bot.getMessage('123', 'notice')).content, session.content)
  equal((await bot.getMessageList('123')).data[0].content, session.content)
  const [receipt] = await bot.createMessage('123', '<qqnt:poke id="bob"/>')
  equal(select(receipt.content, 'system')[0].attrs.kind, 'custom')
  equal(events.length, 4)
  adaptSession(bot, { type: 'message-edit', conversation, message: { ...message, serviceAction: { type: 'phone-call' } } })
  equal(select(events.at(-1).content, 'system')[0].attrs.kind, 'phone-call')
})

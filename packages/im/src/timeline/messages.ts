import { SapError, type Event, type IdentifiedLogin, type ImMessage, type LoginMethods, type User } from '@satoriapp/protocol'
import type { Context } from 'cordis'
import { channelKey, channelResource, type Conversations } from '../conversations.ts'
import type { Dispatch } from '../index.ts'
import type { CachedChannel, IncomingMessage, MessageScope, MessageStore } from '../persistence/store.ts'
import type { Logins } from '../satori.ts'
import { messageCursor, Timeline } from './history.ts'
import { incoming } from './message.ts'

type Content = Parameters<LoginMethods['createMessage']>[1]

export function messages(ctx: Context, logins: Logins, conversations: Conversations, store: MessageStore, dispatch: Dispatch) {
  const inFlight = new Map<string, { count: number, done: Promise<void>, release: () => void }>()
  const timeline = new Timeline(store, source => source.active(), channel => inFlight.get(channelKey(channel))?.done)

  function beginSend(id: string) {
    let current = inFlight.get(id)
    if (!current) {
      const { promise, resolve } = Promise.withResolvers<void>()
      inFlight.set(id, current = { count: 0, done: promise, release: resolve })
    }
    const send = current
    send.count++
    return () => {
      if (--send.count) return
      inFlight.delete(id)
      send.release()
    }
  }
  ctx.effect(() => () => {
    for (const send of inFlight.values()) send.release()
    inFlight.clear()
  })

  function address(scope: MessageScope) {
    const row = conversations.find(scope, scope.channelId)
    return { login: logins.identify(row ?? scope), channel: row ? channelResource(row) : { id: scope.channelId, type: 0 as const } }
  }

  function publish(type: 'message-created' | 'message-updated', row: CachedChannel, message: ImMessage, unreadCount?: number, operator?: User) {
    const { user, guild, member } = message
    dispatch(type, { ...address(row), message, user, guild, member, operator, unreadCount })
  }

  async function markDead(row: MessageScope, id: string, operator?: User) {
    const uid = await store.markDead(row, id)
    await conversations.flush()
    if (!uid) return
    const unreadCount = await store.unreadCount(row)
    dispatch('message-deleted', { ...address(row), message: { id, uid }, operator, unreadCount })
  }

  async function receive(login: IdentifiedLogin, event: Event) {
    const channel = event.channel ?? event.message?.channel
    if (!event.message?.id || !channel) return
    const row = await conversations.remember(login, channel, event.guild?.name)
    if (!ctx.fiber.isRunning) return
    if (event.type === 'message-deleted') return markDead(row, event.message.id, event.operator)
    const message = incoming(event.message, event.user, event.timestamp)
    if (!message) return
    message.guild ??= event.guild
    message.member ??= event.member
    // Replies may precede the send result with the same timestamp. Never delay the echo itself.
    if (message.user.id !== row.selfId) {
      const send = inFlight.get(channelKey(row))
      if (send) await send.done
    }
    if (!ctx.fiber.isRunning) return
    if (event.type === 'message-updated') {
      message.updatedAt ??= event.timestamp
      const changed = await store.ingestBatch(row, [message])
      await conversations.flush()
      for (const item of changed) if (!item.dead) publish('message-updated', row, item, undefined, event.operator)
      return
    }
    const result = await store.ingestLive(row, message)
    await conversations.flush()
    if (result.created) publish('message-created', row, result.message, result.unreadCount, event.operator)
  }

  async function create(scope: MessageScope, content: Content) {
    const bot = logins.require(scope)
    const login = logins.login(bot)
    const finish = beginSend(channelKey(scope))
    try {
      const sent = await bot.createMessage(scope.channelId, content)
      const confirmed: IncomingMessage[] = []
      for (const result of sent ?? []) {
        const item = incoming(result, login.user)
        if (item) confirmed.push(item)
      }
      if (!confirmed.length || !ctx.fiber.isRunning) throw new SapError('send_unconfirmed')
      const row = conversations.find(scope, scope.channelId) ?? await conversations.remember(login,
        sent.find(item => item.channel?.id === scope.channelId)?.channel ?? { id: scope.channelId, type: 0 })
      const unknown = sent.length - confirmed.length
      const rows = await store.ingestSent(row, confirmed, { partial: !!unknown })
      await conversations.flush()
      for (const { message, created } of rows) if (created) publish('message-created', row, message)
      if (unknown) {
        throw new SapError('send_unconfirmed', `${confirmed.length} message${confirmed.length === 1 ? '' : 's'} confirmed sent, but ${unknown} result${unknown === 1 ? '' : 's'} could not be confirmed. Check the conversation before retrying; additional messages may already have been sent.`)
      }
      const results = new Map(rows.map(({ message }) => [message.id, message]))
      return confirmed.map(({ id }) => results.get(id)!)
    } finally {
      finish()
    }
  }

  async function read(row: MessageScope, seq: string) {
    const { message, unreadCount } = await store.markRead(row, messageCursor(seq))
    await conversations.flush()
    const { login, channel } = address(row)
    dispatch('message-read', { login, channel, message, user: login.user, unreadCount })
    return { unreadCount }
  }

  async function remove(row: MessageScope, id: string, local: boolean) {
    if (typeof id !== 'string' || !id) throw new SapError('invalid_request')
    const message = await store.getMessage(row, id)
    if (!message || message.dead) return
    if (!local) {
      const bot = logins.require(row)
      if (!bot.features.includes('message.delete')) throw new SapError('unsupported', 'This login cannot delete platform messages.')
      await bot.deleteMessage(row.channelId, id)
    }
    if (!ctx.fiber.isRunning) throw new Error('IM has stopped.')
    await markDead(row, id)
  }

  async function list(row: MessageScope, query: Parameters<Timeline['list']>[2]) {
    const page = await timeline.list(row, logins.history(row), query)
    await conversations.flush()
    return page
  }

  return { receive, create, read, remove, list }
}

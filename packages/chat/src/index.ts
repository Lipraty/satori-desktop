import type {} from '@satoriapp/im'
import { observable } from '@satoriapp/rpc'
import type {} from '@satoriapp/ui/server'
import type { ConversationEntry, IdentifiedLogin, Login } from '@satoriapp/protocol'
import { isDeepStrictEqual } from 'node:util'
import { defineComponent } from 'cordis'
import type { ChannelSummary, ChatConnection, ConnectionStatus, MessageListParams, PersonLogin } from '../shared/protocol.ts'
import { conversationId, initialSnapshot, observeLogins, openDirect, projection, projectLogin, projectMessage, projectUser } from './common.ts'
import { registerComposer } from './composer.ts'

function statusOf(status: number): ConnectionStatus {
  return status === 1 ? 'ready' : status === 2 || status === 4 ? 'connecting' : 'offline'
}

function keyOf(login: IdentifiedLogin, channelId: string) {
  return conversationId(login.platform, login.user.id, channelId)
}

function summarize({ login, channel, conversation, unreadCount, message, user }: ConversationEntry): ChannelSummary {
  return {
    conversation_id: keyOf(login, channel.id), channel_id: channel.id,
    platform: login.platform, self_id: login.user.id, self_name: login.user.name || login.user.id,
    name: channel.name || user?.name || channel.id, status: statusOf(login.status),
    ...(channel.type === 1 ? { kind: 'direct' as const } : channel.type === 0 ? { kind: 'guild' as const } : {}),
    pinned: conversation.pinned, unread_count: unreadCount,
    can_delete: login.status === 1 && !!login.features?.includes('message.delete'),
    ...(message && { last_message: { id: message.id, seq: message.seq, content: message.content, created_at: message.createdAt } }),
  }
}

function historyOptions({ before, after, around, next, direction }: MessageListParams) {
  let cursor = next
  for (const [side, anchor] of [['before', before], ['after', after], ['around', around]] as const) {
    if (anchor === undefined) continue
    if (cursor !== undefined || (direction && direction !== side)) throw new TypeError('Expected a single message anchor and matching direction.')
    cursor = anchor
    direction = side
  }
  return { cursor, direction }
}

export default defineComponent({
  name: 'sad:chat',
  inject: ['im', 'rpc'],
  apply(ctx) {
    ctx.inject(['ui'], ({ ui }) => {
      ui.entry({ name: 'chat', dev: new URL('../ui/index.ts', import.meta.url), prod: new URL('../dist/index.js', import.meta.url) })
    })
    const rpc = ctx.rpc
    const current = observable<ChannelSummary[]>([])
    const positions = new Map<string, number>()
    const touched = new Set<string>()
    let loading = true
    let stopped = false
    let logins: Login[] = []
    let accounts: PersonLogin[] = []
    let statusSnapshot: { connection: ChatConnection } = { connection: { revision: 0, status: 'unconfigured' } }
    const conversations = projection(() => current)
    const chatLogins = projection(() => accounts)
    const imStatus = projection(() => statusSnapshot)

    function publishStatus() {
      const selected = logins.find(login => statusOf(login.status) === 'ready')
        ?? logins.find(login => statusOf(login.status) === 'connecting') ?? logins[0]
      const status = selected ? statusOf(selected.status) : current.length ? 'offline' : 'unconfigured'
      const account = selected?.platform && selected.user
        ? { id: selected.user.id, name: selected.user.name || selected.user.id, platform: selected.platform } : undefined
      const { connection } = statusSnapshot
      if (connection.status === status && isDeepStrictEqual(connection.account, account)) return
      statusSnapshot = { connection: { revision: connection.revision + 1, status, ...(account && { account }) } }
      imStatus.publish()
    }

    function update(entry: ConversationEntry) {
      if (stopped) return
      const summary = summarize(entry)
      const id = summary.conversation_id
      if (loading) touched.add(id)
      const index = positions.get(id) ?? current.length
      positions.set(id, index)
      if (!isDeepStrictEqual(current[index], summary)) {
        current[index] = summary
        conversations.publish()
      }
      publishStatus()
    }

    ctx.on('im/conversation-updated', update)
    ctx.on('im/message-created', ({ login, channel, message, unreadCount }) => {
      rpc.emit('message-created', { conversation_id: keyOf(login, channel.id), message: projectMessage(message),
        ...(unreadCount !== undefined && { unread_count: unreadCount }) })
    })
    ctx.on('im/message-updated', ({ login, channel, message }) => {
      rpc.emit('message-updated', { conversation_id: keyOf(login, channel.id), message: projectMessage(message) })
    })
    ctx.on('im/message-deleted', ({ login, channel, message, unreadCount }) => {
      rpc.emit('message-deleted', { conversation_id: keyOf(login, channel.id), message_id: message.id,
        uid: message.uid, unread_count: unreadCount })
    })
    ctx.on('im/message-read', ({ login, channel, message, user, unreadCount }) => {
      rpc.emit('message-read', { conversation_id: keyOf(login, channel.id), seq: message.seq,
        message: projectMessage(message), user: projectUser(user), unread_count: unreadCount })
    })
    ctx.effect(() => () => { stopped = true })
    const loginsReady = observeLogins(ctx, next => {
      logins = next
      const projected = next.map(projectLogin)
      if (!isDeepStrictEqual(accounts, projected)) {
        accounts = projected
        chatLogins.publish()
      }
      publishStatus()
    })
    const conversationsReady = initialSnapshot(ctx, async () => {
      const { data } = await ctx.im.getConversationList()
      if (stopped) return
      for (const entry of data) if (!touched.has(keyOf(entry.login, entry.channel.id))) update(entry)
      loading = false
      touched.clear()
      publishStatus()
    })

    async function known(id: string) {
      await conversationsReady()
      const position = positions.get(id)
      if (position === undefined) throw new Error('Unknown channel.')
      return current[position]
    }
    rpc.handle('im.status', imStatus.read(async () => { await Promise.all([loginsReady(), conversationsReady()]) }))
    rpc.handle('conversation.list', conversations.read(conversationsReady))
    rpc.handle('chat.login.list', chatLogins.read(loginsReady))
    rpc.handle('chat.user.channel.create', params => openDirect(ctx, params))
    rpc.handle('conversation.pin', async ({ conversation_id, pinned }) => {
      const channel = await known(conversation_id)
      await ctx.im.as({ platform: channel.platform, selfId: channel.self_id }).pinConversation(channel.channel_id, pinned)
    })
    rpc.handle('message.list', async params => {
      const channel = await known(params.conversation_id)
      const { cursor, direction } = historyOptions(params)
      const page = await ctx.im.as({ platform: channel.platform, selfId: channel.self_id })
        .getMessageList(channel.channel_id, cursor, direction, params.limit, params.order)
      return { data: page.data.map(projectMessage), has_more: page.next != null || page.prev != null,
        next: page.next ?? null, prev: page.prev ?? null, ...(page.error && { error: page.error }) }
    })
    rpc.handle('message.read', async ({ conversation_id, seq }) => {
      const channel = await known(conversation_id)
      const { unreadCount } = await ctx.im.as({ platform: channel.platform, selfId: channel.self_id }).readMessage(channel.channel_id, seq)
      return { unread_count: unreadCount }
    })
    rpc.handle('message.delete', async ({ conversation_id, message_id }) => {
      const channel = await known(conversation_id)
      await ctx.im.as({ platform: channel.platform, selfId: channel.self_id }).deleteMessage(channel.channel_id, message_id)
    })
    rpc.handle('message.hide', async ({ conversation_id, message_id }) => {
      const channel = await known(conversation_id)
      await ctx.im.as({ platform: channel.platform, selfId: channel.self_id }).hideMessage(channel.channel_id, message_id)
    })
    registerComposer(ctx, known)
  },
})

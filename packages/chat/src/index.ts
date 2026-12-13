import { observable } from '@satoriapp/rpc'
import type {} from '@satoriapp/ui/server'
import type { ConversationEntry, IdentifiedLogin } from '@satoriapp/protocol'
import { isDeepStrictEqual } from 'node:util'
import { defineComponent } from 'cordis'
import Schema from 'schemastery'
import type { ChannelSummary, ConnectionStatus, MessageListParams, PersonLogin } from '../shared/protocol.ts'
import { conversationId, initialSnapshot, observeLogins, openDirect, projection, projectFriend, projectMessage, projectUser, selectLogin } from './common.ts'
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

export const Config = Schema.object({
  chat: Schema.boolean().default(true).description('Enable the chat page.'),
  person: Schema.boolean().default(true).description('Enable the contacts page.'),
})

export default defineComponent({
  name: 'sad:chat',
  inject: ['im', 'rpc'],
  Config,
  apply(ctx, config) {
    ctx.inject(['ui'], ({ ui }) => {
      if (config.chat !== false) ui.entry({ name: 'chat', dev: new URL('../ui/index.ts', import.meta.url), prod: new URL('../dist/index.js', import.meta.url) })
      if (config.person !== false) ui.entry({ name: 'person', dev: new URL('../ui/person.ts', import.meta.url), prod: new URL('../dist/person.js', import.meta.url) })
    })
    const rpc = ctx.rpc
    const current = observable<ChannelSummary[]>([])
    const channels = new Map<string, Pick<ConversationEntry, 'login' | 'channel'> & { index: number }>()
    const touched = new Set<string>()
    let loading = true
    let stopped = false
    let accounts: PersonLogin[] = []
    const conversations = projection(() => current)
    const loginProjection = projection(() => accounts)

    function update(entry: ConversationEntry) {
      if (stopped) return
      const summary = summarize(entry)
      const id = summary.conversation_id
      if (loading) touched.add(id)
      const index = channels.get(id)?.index ?? current.length
      channels.set(id, { index, login: entry.login, channel: entry.channel })
      if (!isDeepStrictEqual(current[index], summary)) {
        current[index] = summary
        conversations.publish()
      }
    }

    ctx.on('im/conversation-updated', update)
    ctx.on('im/message-preview', (login, channelId, message) => {
      rpc.emit('message-preview', {
        conversation_id: conversationId(login.platform, login.user.id, channelId),
        message: message && {
          pending_id: message.id, channel_id: channelId, created_at: message.createdAt,
          user: projectUser(message.user), content: message.content,
        },
      })
    })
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
      if (!isDeepStrictEqual(accounts, next)) {
        accounts = next
        loginProjection.publish()
      }
    })
    const conversationsReady = initialSnapshot(ctx, async () => {
      const { data } = await ctx.im.getConversationList()
      if (stopped) return
      for (const entry of data) if (!touched.has(keyOf(entry.login, entry.channel.id))) update(entry)
      loading = false
      touched.clear()
    })

    async function known(id: string) {
      await conversationsReady()
      const entry = channels.get(id)
      if (!entry) throw new Error('Unknown channel.')
      return entry
    }
    rpc.handle('conversation.list', conversations.read(conversationsReady))
    rpc.handle('login.list', loginProjection.read(loginsReady))
    rpc.handle('friend.list', async ({ login, body }) => {
      const page = await selectLogin(ctx, login.sn).getFriendList(body.next)
      return { data: page.data.map(projectFriend), ...(page.next !== undefined && { next: page.next }) }
    })
    rpc.handle('user.channel.create', async params => {
      await loginsReady()
      return openDirect(ctx, params)
    })
    rpc.handle('conversation.pin', async ({ conversation_id, pinned }) => {
      const { login, channel } = await known(conversation_id)
      await login.pinConversation(channel.id, pinned)
    })
    rpc.handle('message.list', async params => {
      const { login, channel } = await known(params.conversation_id)
      const { cursor, direction } = historyOptions(params)
      const page = await login.getMessageList(channel.id, cursor, direction, params.limit, params.order)
      return { data: page.data.map(projectMessage), has_more: page.next != null || page.prev != null,
        next: page.next ?? null, prev: page.prev ?? null, ...(page.error && { error: page.error }) }
    })
    rpc.handle('message.read', async ({ conversation_id, seq }) => {
      const { login, channel } = await known(conversation_id)
      const { unreadCount } = await login.readMessage(channel.id, seq)
      return { unread_count: unreadCount }
    })
    rpc.handle('message.delete', async ({ conversation_id, message_id }) => {
      const { login, channel } = await known(conversation_id)
      await login.deleteMessage(channel.id, message_id)
    })
    rpc.handle('message.hide', async ({ conversation_id, message_id }) => {
      const { login, channel } = await known(conversation_id)
      await login.hideMessage(channel.id, message_id)
    })
    registerComposer(ctx, known)
  },
})

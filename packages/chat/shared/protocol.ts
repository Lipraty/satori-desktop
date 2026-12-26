import type { IM, LoginMethods } from '@satoriapp/im'
import type {} from '@satoriapp/rpc'
import type { Universal } from '@satoriapp/protocol'
import type { Universal as SP } from '@satorijs/core'

export type ConnectionStatus = 'unconfigured' | 'connecting' | 'ready' | 'offline'

// Opening a channel is not establishing Conversation membership.
export type ConversationTarget = Pick<Universal.Conversation, 'login' | 'channel' | 'user'> & { guild?: SP.Guild }

// The slot's UI key is distinct from the platform address used by its consumers.
export interface ChannelTarget {
  conversation_id: string
  platform: string
  self_id: string
  channel_id: string
}

export type Methods = Pick<LoginMethods, 'getMessageList' | 'getFriendList' | 'getGuildList' | 'getChannelList'
  | 'getGuildMemberList' | 'updateConversation' | 'readMessage' | 'deleteMessage' | 'createDirectChannel'>

export type MessageEvent =
  | { type: 'message-created', message: Universal.Message }
  | { type: 'message-updated' | 'message-deleted', message: NonNullable<Universal.Event['message']> }

export interface Attachment {
  name: string
  type: string
  data: ArrayBuffer
}

type LoginRoutes = {
  [K in keyof Methods as `im.${K}`]: (platform: string, selfId: string, ...args: Parameters<Methods[K]>) => ReturnType<Methods[K]>
}

type Observe<K extends 'getLoginList' | 'getConversationList'> = () => AsyncGenerator<Awaited<ReturnType<IM[K]>>, undefined>

export function displayName(user: SP.User, member?: SP.GuildMember) {
  return member?.nick || member?.name || user.nick || user.name || user.id
}

export function accountLabel({ user, platform }: SP.Login) {
  const name = displayName(user!)
  return `${name === user!.id ? name : `${name} (${user!.id})`} · ${platform}`
}

export function author(message: SP.Message) {
  const user = message.user ?? message.member?.user
  return user ? displayName(user, message.member) : 'Unknown sender'
}

export function loginKey(login: SP.Login) {
  return JSON.stringify([login.platform, login.user!.id])
}

export function conversationKey(login: SP.Login, channel: SP.Channel) {
  return JSON.stringify([login.platform, login.user!.id, channel.id])
}

export function messageKey(message: Universal.Message) {
  return message.id === undefined ? `seq:${message.seq}` : `id:${message.id}`
}

export function sameMessage(a: Partial<Universal.Message>, b: Partial<Universal.Message>) {
  if (a.uid !== undefined && b.uid !== undefined) return a.uid === b.uid
  if (a.id !== undefined && b.id !== undefined) return a.id === b.id
  return a.seq !== undefined && a.seq === b.seq
}

declare module '@satoriapp/rpc' {
  interface RpcEvents {
    'config.rebuildWindows': null
  }
  interface RpcRoutes extends LoginRoutes {
    'im.getLoginList': Observe<'getLoginList'>
    'im.getConversationList': Observe<'getConversationList'>
    'im.watchMessages'(platform: string, selfId: string, channelId: string): AsyncGenerator<MessageEvent[], undefined>
    'im.createMessage'(platform: string, selfId: string, channelId: string, text: string, reply?: string, files?: Attachment[]): Promise<void>
  }
}

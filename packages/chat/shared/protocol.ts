import type {} from '@satoriapp/rpc'
import type { Channel, Direction, Friend, ImMessage, List, Login, Order, User, Wire } from '@satoriapp/protocol'

export type ConnectionStatus = 'unconfigured' | 'connecting' | 'ready' | 'offline'

export interface ChannelSummary {
  readonly conversation_id: string
  readonly channel_id: string
  readonly platform: string
  readonly name: string
  readonly self_id: string
  readonly self_name: string
  readonly status: ConnectionStatus
  readonly kind?: 'guild' | 'direct'
  readonly unread_count: number
  readonly pinned: boolean
  readonly can_delete: boolean
  readonly last_message?: { readonly id: string, readonly seq: string, readonly content: string, readonly created_at: number }
}

export interface ChatConnection {
  readonly revision: number
  readonly status: ConnectionStatus
  readonly account?: { readonly id: string, readonly name: string, readonly platform: string }
}

export type ChatUser = Wire<User>
export interface ChatMessage {
  readonly id: string
  readonly uid: string
  readonly seq: string
  readonly channel_id: string
  readonly created_at: number
  readonly updated_at?: number
  readonly user: ChatUser
  readonly content: string
  readonly dead: boolean
  readonly sync_flag: ImMessage['syncFlag']
}
export interface PendingChatMessage {
  readonly pending_id: string
  readonly channel_id: string
  readonly created_at: number
  readonly user: ChatUser
  readonly content: string
  readonly attachments?: readonly string[]
}

export interface MessageCreateParams {
  conversation_id: string
  content: string
  reply_to?: string
  attachments?: Array<{ name: string, mime_type: string, data: ArrayBuffer }>
}

interface WatchParams { watch?: boolean }

export type PersonLogin = Wire<Login>
export type PersonFriend = Wire<Friend>

export interface MessageListParams {
  conversation_id: string
  before?: string
  after?: string
  around?: string
  direction?: Direction
  order?: Order
  limit?: number
  next?: string
}

export interface MessagePage {
  data: ChatMessage[]
  has_more: boolean
  next: string | null
  prev: string | null
  error?: string
}

interface OpenDirectParams {
  login: { sn: number }
  body: { user_id: string, guild_id?: string }
}

interface OpenDirectResult {
  body: Wire<Channel>
  conversation_id: string
}

declare module '@satoriapp/rpc' {
  interface RpcRoutes {
    'im.status': (params?: WatchParams) => Promise<{ connection: ChatConnection }>
    'conversation.list': (params?: WatchParams) => Promise<ChannelSummary[]>
    'conversation.pin': (params: { conversation_id: string, pinned: boolean }) => Promise<void>
    'message.list': (params: MessageListParams) => Promise<MessagePage>
    'message.create': (params: MessageCreateParams) => AsyncGenerator<PendingChatMessage | ChatMessage, ChatMessage>
    'message.delete': (params: { conversation_id: string, message_id: string }) => Promise<void>
    'message.hide': (params: { conversation_id: string, message_id: string }) => Promise<void>
    'message.read': (params: { conversation_id: string, seq: string }) => Promise<{ unread_count: number }>
    'chat.login.list': (params?: WatchParams) => Promise<PersonLogin[]>
    'chat.user.channel.create': (params: OpenDirectParams) => Promise<OpenDirectResult>
    'login.list': (params?: WatchParams) => Promise<PersonLogin[]>
    'friend.list': (params: { login: { sn: number }, body: { next?: string } }) => Promise<Wire<List<Friend>>>
    'user.channel.create': (params: OpenDirectParams) => Promise<OpenDirectResult>
  }
  interface RpcEvents {
    'message-created': { conversation_id: string, message: ChatMessage, unread_count?: number }
    'message-updated': { conversation_id: string, message: ChatMessage }
    'message-deleted': { conversation_id: string, message_id: string, uid: string, unread_count?: number }
    'message-read': { conversation_id: string, seq: string, unread_count: number, message: ChatMessage, user: ChatUser }
  }
}

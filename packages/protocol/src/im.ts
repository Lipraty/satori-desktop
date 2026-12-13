import type { BidiList, Channel, Direction, Guild, GuildMember, List, Login, Message, Methods, Order, User } from '@satorijs/protocol'

export const SyncFlag = {
  SPAN: 0,
  OLDEST: 1,
  NEWEST: 2,
  ISOLATED: 3,
} as const
export type SyncFlag = (typeof SyncFlag)[keyof typeof SyncFlag]

export interface ImMessage extends Message {
  id: string
  uid: string
  seq: string
  channelId: string
  syncFlag: SyncFlag
  dead: boolean
  user: User
  content: string
  createdAt: number
}

export interface MessagePage extends BidiList<ImMessage> {
  /** A partial page with a retryable gap, not the end of history. */
  error?: string
}

export interface LoginIdentity {
  platform: string
  selfId: string
}

// A retained timeline need not have a live adapter or a runtime serial number.
export interface IdentifiedLogin extends Partial<Login> {
  platform: string
  user: User
  status: Login['status']
}

export type LoginSelector = LoginIdentity | IdentifiedLogin | Pick<Login, 'sn' | 'platform' | 'user'>

export interface Conversation {
  pinned: boolean
}

export interface ConversationEntry {
  conversation: Conversation
  login: IdentifiedLogin
  channel: Channel
  message?: ImMessage
  user?: User
  unreadCount: number
}

export interface ImMethods {
  getLoginList(): Promise<Login[]>
  getConversationList(): Promise<List<ConversationEntry>>
}

export interface LoginMethods extends Pick<Methods,
  | 'getUser' | 'getFriendList' | 'getGuild' | 'getGuildList' | 'getGuildMember' | 'getGuildMemberList'
  | 'getChannel' | 'getChannelList' | 'createDirectChannel' | 'createUpload' | 'deleteMessage'
> {
  createMessage(channelId: string, content: Parameters<Methods['createMessage']>[1]): Promise<ImMessage[]>
  getMessageList(channelId: string, next?: string, direction?: Direction, limit?: number, order?: Order): Promise<MessagePage>
  readMessage(channelId: string, seq: string): Promise<{ unreadCount: number }>
  hideMessage(channelId: string, messageId: string): Promise<void>
  pinConversation(channelId: string, pinned: boolean): Promise<void>
}

interface MessageEvent {
  login: IdentifiedLogin
  channel: Channel
  message: ImMessage
  user: User
  guild?: Guild
  member?: GuildMember
  operator?: User
  unreadCount?: number
}

export interface ImEvents {
  'login-added': { login: Login }
  'login-updated': { login: Login }
  'login-removed': { login: Login }
  'conversation-updated': ConversationEntry
  'message-created': MessageEvent
  'message-updated': MessageEvent
  'message-deleted': {
    login: IdentifiedLogin
    channel: Channel
    message: Pick<ImMessage, 'id' | 'uid'>
    operator?: User
    unreadCount: number
  }
  'message-read': MessageEvent & { unreadCount: number }
}

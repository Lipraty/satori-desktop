import type { BidiList, Channel, Direction, Friend, Guild, GuildMember, GuildRole, List, Login, Message, Methods, Order, User } from '@satorijs/protocol'
import type {} from 'cordis'
import type { MediaResolver } from './media.ts'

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

export interface Conversation {
  pinned: boolean
}

export interface ConversationEntry {
  conversation: Conversation
  login: ImLogin
  channel: Channel
  message?: ImMessage
  user?: User
  unreadCount: number
}

export interface ImMethods {
  getLoginList(): Promise<Login[]>
  getConversationList(): Promise<List<ConversationEntry>>
}

export class Account<T extends ImLogin = ImLogin> {
  private readonly rows: T[] = []
  readonly logins = new Proxy<readonly T[]>(this.rows, {
    get(rows, key, receiver) {
      if (typeof key !== 'string' || key in rows) return Reflect.get(rows, key, receiver)
      return rows.find(login => login.sid === key)
    },
    has(rows, key) {
      return key in rows || rows.some(login => login.sid === key)
    },
    set: () => false,
    deleteProperty: () => false,
  }) as readonly T[] & { readonly [sid: `${string}:${string}`]: T | undefined }

  bind(login: T) {
    if (this.logins[`${login.platform}:${login.user.id}`]) throw new Error('Login already bound.')
    if (login.platform === 'im' && this.rows.some(item => item.platform === 'im')) {
      throw new Error('An account can only bind one IM login.')
    }
    this.rows.push(login)
    return login
  }
}

export interface IM extends ImMethods {
  readonly account: Account
}

export interface ImLogin extends IdentifiedLogin, Pick<Methods,
  | 'getUser' | 'getFriendList' | 'getGuild' | 'getGuildList' | 'getGuildMember' | 'getGuildMemberList'
  | 'getChannel' | 'getChannelList' | 'createDirectChannel' | 'createUpload' | 'deleteMessage'
> {
  readonly sid: string
  createMessage(channelId: string, content: Parameters<Methods['createMessage']>[1]): Promise<ImMessage[]>
  getMessageList(channelId: string, next?: string, direction?: Direction, limit?: number, order?: Order): Promise<MessagePage>
  readMessage(channelId: string, seq: string): Promise<{ unreadCount: number }>
  hideMessage(channelId: string, messageId: string): Promise<void>
  pinConversation(channelId: string, pinned: boolean): Promise<void>
}

interface Resources {
  user: User
  friend: Friend
  guild: Guild
  member: GuildMember
  role: GuildRole
  channel: Channel
  message: Message
}

export type ImResource = {
  [K in keyof Resources]: [type: K, resource: Resources[K], login: LoginIdentity]
}[keyof Resources]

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

export type ImHooks = { [K in keyof ImEvents as `im/${K}`]: (event: ImEvents[K]) => void }

declare module 'cordis' {
  interface Context { im: IM }
  interface Events extends ImHooks {
    'im/resource'(...args: ImResource): void
    'im/internal': MediaResolver
    // Local presentation only. A preview is not a committed SAP event or a read cursor.
    'im/message-preview'(login: IdentifiedLogin, channelId: string, message?: Pick<ImMessage, 'id' | 'user' | 'createdAt' | 'content'>): void
  }
}

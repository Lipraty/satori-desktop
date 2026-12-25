import * as SP from '@satorijs/protocol'

export type {
  Argv,
  BidiList,
  Button,
  Command,
  Direction,
  Emoji,
  Field,
  List,
  Login,
  Method,
  Order,
  SendOptions,
  WebSocket,
} from '@satorijs/protocol'

function Method(name: keyof Methods, ...fields: string[]): SP.Method {
  return { name, fields: fields.map(name => ({ name })), isForm: false }
}

export const Methods: Record<string, SP.Method> = {
  ...SP.Methods,
  'login.list': Method('getLoginList'),
  'conversation.list': Method('getConversationList'),
  'conversation.update': Method('updateConversation', 'channel_id', 'update'),
  'message.read': Method('readMessage', 'channel_id', 'seq'),
  'event.search': Method('searchEvent', 'event', 'next', 'limit'),
}

type DeepPartial<T> = { [K in keyof T]?: DeepPartial<T[K]> }

export interface Methods extends SP.Methods {
  getLoginList(): Promise<SP.List<SP.Login>>
  getConversationList(): Promise<SP.List<Conversation>>
  updateConversation(channelId: string, update: Partial<Pick<Conversation, 'pinned' | 'hidden'>>): Promise<Conversation>
  readMessage(channelId: string, seq: string): Promise<void>
  /** All supplied fields must match the same event at the same point in history. */
  searchEvent(event: DeepPartial<Event>, next?: string, limit?: number): Promise<SP.List<Event>>

  // IM reads return local resources. Platform actions, including createMessage, keep their SP receipts.
  getUser(...args: Parameters<SP.Methods['getUser']>): Promise<User>
  getFriendList(...args: Parameters<SP.Methods['getFriendList']>): Promise<SP.List<Friend>>
  getGuild(...args: Parameters<SP.Methods['getGuild']>): Promise<Guild>
  getGuildList(...args: Parameters<SP.Methods['getGuildList']>): Promise<SP.List<Guild>>
  getGuildMember(...args: Parameters<SP.Methods['getGuildMember']>): Promise<GuildMember>
  getGuildMemberList(...args: Parameters<SP.Methods['getGuildMemberList']>): Promise<SP.List<GuildMember>>
  getGuildRoleList(...args: Parameters<SP.Methods['getGuildRoleList']>): Promise<SP.List<GuildRole>>
  getChannel(...args: Parameters<SP.Methods['getChannel']>): Promise<Channel>
  getChannelList(...args: Parameters<SP.Methods['getChannelList']>): Promise<SP.List<Channel>>
  getMessage(...args: Parameters<SP.Methods['getMessage']>): Promise<Message>
  /** The cursor is a position in this Login's channel timeline, not an adapter token. */
  getMessageList(...args: Parameters<SP.Methods['getMessageList']>): Promise<SP.BidiList<Message>>
  /** Delete on the platform first. A platform deletion event applies locally without another request. */
  deleteMessage(channelId: string, messageId: string): Promise<void>
}

export interface Resource {
  /** Local primary key, available only after insertion. */
  uid?: string
  deleted?: boolean
}

export type User = SP.User & Resource
export type Guild = SP.Guild & Resource
export type GuildRole = SP.GuildRole & Resource

export interface Friend extends SP.Friend, Resource {
  user?: User
}

export interface GuildMember extends SP.GuildMember, Resource {
  user?: User
  roles?: GuildRole[]
}

export interface Channel extends SP.Channel, Resource {
  /** Fixed seq coordinate, even when the message at that position moves or is deleted. */
  read?: string
}

export interface Conversation {
  login: SP.Login
  channel: Channel
  guild?: Guild
  user?: User
  friend?: Friend
  message?: Message
  pinned: boolean
  hidden: boolean
  unread: number
}

export const SyncFlag = {
  SPAN: 0,
  OLDEST: 1,
  NEWEST: 2,
  ISOLATED: 3,
} as const
export type SyncFlag = typeof SyncFlag[keyof typeof SyncFlag]

export interface Message extends SP.Message, Resource {
  seq: string
  syncFlag: SyncFlag
  /** Stop fetching older platform history at this message. Does not affect visibility. */
  dead?: boolean
}

export interface Event extends Omit<SP.Event, '_type' | '_data'> {
  channel?: Channel
  guild?: Guild
  user?: User
  operator?: User
  friend?: Friend
  member?: GuildMember
  role?: GuildRole
  /** A creation carries a full Message; other events may only reference it. */
  message?: SP.Message & Partial<Message>
  conversation?: Conversation
}

// SP publishes these enum objects at runtime but declares them as ambient const enums.
export const { Opcode, Status }: { Opcode: Readonly<typeof SP.Opcode>, Status: Readonly<typeof SP.Status> } = SP
export type Opcode = SP.Opcode
export type Status = SP.Status

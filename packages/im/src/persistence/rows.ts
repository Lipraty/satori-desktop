import { SyncFlag, type Channel, type GuildMember, type ImMessage, type Message, type User } from '@satoriapp/protocol'
import type { Database } from '@cordisjs/database'

export interface MessageScope {
  readonly platform: string
  readonly selfId: string
  readonly channelId: string
}

export interface IncomingMessage extends Message {
  id: string
  user: User
  content?: string
  createdAt: number
}

export interface CachedChannel extends MessageScope {
  peer?: string | null
  kind?: 'guild' | 'direct'
  selfName: string
  channelName: string
  channel?: Channel
}

export interface Scope {
  source_id: string
  platform: string
  channel_id: string
}

export interface MessageRow extends Scope {
  uid: bigint
  id: string
  seq?: bigint
  sync_flag: number
  dead: boolean
  observed_live: boolean
  user_id: string
  user?: User
  user_name: string
  member?: StoredMember
  guild?: Message['guild']
  content: string
  created_at: number
  updated_at?: number
}

export interface ChannelRow extends Scope {
  peer?: string
  kind?: CachedChannel['kind']
  last_read_seq?: bigint
  pinned: boolean
  listed: boolean
  account_id: string
  account_name: string
  channel_name: string
  channel?: Channel
}

type StoredMember = Omit<GuildMember, 'roles'> & {
  roles?: Array<Omit<NonNullable<GuildMember['roles']>[number], 'permissions'> & { permissions?: string }>
}

export function storeMember({ roles, ...member }: GuildMember): StoredMember {
  return {
    ...member,
    ...(roles && { roles: roles.map(({ permissions, ...role }) => ({
      ...role, ...(permissions != null && { permissions: String(permissions) }),
    })) }),
  }
}

function readMember({ roles, ...member }: StoredMember): GuildMember {
  return {
    ...member,
    ...(roles && { roles: roles.map(({ permissions, ...role }) => ({
      ...role, ...(permissions != null && { permissions: BigInt(permissions) }),
    })) }),
  }
}

// The local database and app portals resolve Cordis from separate installations.
declare module 'cordis' {
  interface Context {
    database: Database
  }
}

declare module '@cordisjs/database' {
  interface Tables {
    messages: MessageRow
    chat_channels: ChannelRow
    im_store_meta: { key: string, value: string }
  }
}

export type StoredMessage = ImMessage

export function sourceKey(selfId: string) {
  return JSON.stringify([selfId])
}

export function scoped({ selfId, platform, channelId }: MessageScope) {
  return { source_id: sourceKey(selfId), platform, channel_id: channelId }
}

export function readMessage(row: MessageRow): StoredMessage {
  return {
    uid: String(row.uid), id: row.id, seq: row.seq!.toString(), channelId: row.channel_id,
    syncFlag: row.sync_flag as SyncFlag, dead: row.dead,
    user: row.user ?? { id: row.user_id, name: row.user_name }, content: row.content, createdAt: row.created_at,
    ...(row.updated_at != null && { updatedAt: row.updated_at }),
    ...(row.member != null && { member: readMember(row.member) }),
    ...(row.guild != null && { guild: row.guild }),
  }
}

export function readChannel(row: ChannelRow): CachedChannel {
  return {
    selfId: row.account_id, platform: row.platform, channelId: row.channel_id,
    selfName: row.account_name, channelName: row.channel_name,
    peer: row.peer ?? null, kind: row.kind ?? (row.peer != null ? 'direct' : undefined),
    ...(row.channel != null && { channel: row.channel }),
  }
}

import { randomUUID } from 'node:crypto'
import { Eval, type Database, type Tables } from '@cordisjs/database'
import { pick, type Universal as SP } from '@satorijs/core'
import {
  SapError,
  SyncFlag,
  type Conversation,
  type ConversationEntry,
  type IM,
  type ImEvents,
  type ImHooks,
  type ImResource,
  type LoginIdentity,
} from '@satoriapp/protocol'
import { Service, type Context } from 'cordis'
import { Account, Login } from './account.ts'
import { Native } from './adapter/index.ts'
import type { ChannelKey } from './conversation.ts'
import { expose, type Message } from './message/index.ts'
import { cursor } from './message/sequence.ts'
import { Span, type Side } from './message/span.ts'
import { attach, user as profile, type ImSession } from './satori.ts'

function serialize(data: object) {
  return JSON.stringify(data, (_, item) => typeof item === 'bigint' ? String(item) : item)
}

function unpack({ data, uid, seq, channelId, dead, live, syncFlag }: Tables['im_messages']): Message {
  const value = JSON.parse(data, (key, item) => key === 'permissions' && item != null ? BigInt(item) : item)
  return { ...value, content: value.content ?? '', uid, seq: seq!, channelId, dead, live, syncFlag }
}

declare module 'cordis' {
  interface Context {
    database: Database
  }
}

declare module '@cordisjs/database' {
  interface Tables {
    im_logins: LoginIdentity
    im_users: { platform: string } & SP.User
    im_guilds: { platform: string } & SP.Guild
    im_channels: LoginIdentity & SP.Channel & { peerId?: string }
    im_friends: LoginIdentity & { userId: string; nick?: string }
    im_guild_members: Omit<SP.GuildMember, 'user' | 'roles'> & {
      platform: string
      guildId: string
      userId: string
      roleIds?: string[]
    }
    im_guild_roles: Omit<SP.GuildRole, 'permissions'> & {
      platform: string
      guildId: string
      permissions?: string
    }
    im_conversations: ChannelKey & Conversation
    im_reads: ChannelKey & { seq: bigint }
    im_messages: ChannelKey & {
      uid: bigint
      id: string
      seq?: bigint
      userId: string
      syncFlag: SyncFlag
      dead: boolean
      live: boolean
      data: string
    }
    im_events: LoginIdentity & { uid: bigint; timestamp: number; type: string; data: string }
  }
}

function defineTables(db: Database) {
  const login = { platform: 'string', selfId: 'string' } as const
  const channel = { ...login, channelId: 'string' } as const
  const primary = Object.keys(channel) as (keyof ChannelKey)[]
  db.extend('im_logins', login, { primary: ['platform', 'selfId'] })
  db.extend('im_conversations', { ...channel, pinned: { type: 'boolean', initial: false } }, { primary })
  db.extend('im_reads', { ...channel, seq: 'bigint' }, { primary })
  const text = { type: 'string', nullable: true } as const
  const number = { type: 'integer', nullable: true } as const
  const flag = { type: 'boolean', nullable: true } as const
  const resource = { platform: 'string', id: 'string' } as const
  db.extend('im_users', {
    ...resource, name: text, nick: text, avatar: text, isBot: flag, discriminator: text,
  }, { primary: ['platform', 'id'] })
  db.extend('im_guilds', { ...resource, name: text, avatar: text }, { primary: ['platform', 'id'] })
  db.extend('im_channels', {
    ...login, id: 'string', type: 'unsigned', name: text, parentId: text, position: number, peerId: text,
  }, { primary: ['platform', 'selfId', 'id'] })
  db.extend('im_friends', {
    ...login, userId: 'string', nick: text,
  }, { primary: ['platform', 'selfId', 'userId'] })
  db.extend('im_guild_members', {
    platform: 'string', guildId: 'string', userId: 'string',
    name: text, nick: text, avatar: text, title: text, joinedAt: number, roleIds: { type: 'json', nullable: true },
  }, { primary: ['platform', 'guildId', 'userId'] })
  db.extend('im_guild_roles', {
    ...resource, guildId: 'string', name: text, color: number, position: number, hoist: flag, mentionable: flag,
    // SP permission bitsets can exceed the signed 64-bit range.
    permissions: text,
  }, { primary: ['platform', 'guildId', 'id'] })
  db.extend(
    'im_events',
    { ...login, uid: 'bigint', timestamp: 'unsigned', type: 'string', data: 'text' },
    { primary: 'uid', autoInc: true },
  )
  db.extend(
    'im_messages',
    {
      ...channel,
      uid: 'bigint',
      id: 'string',
      seq: { type: 'bigint', nullable: true },
      userId: 'string',
      syncFlag: 'unsigned',
      dead: 'boolean',
      live: 'boolean',
      data: 'text',
    },
    {
      primary: 'uid',
      autoInc: true,
      unique: db.tables.im_messages ? [] : [[...primary, 'seq'], [...primary, 'id']],
    },
  )
}

const recordedEvents = {
  'friend-request': true,
  'guild-request': true,
  'guild-member-request': true,
  'friend-added': true,
  'friend-removed': true,
  'guild-added': true,
  'guild-removed': true,
  'guild-member-added': true,
  'guild-member-removed': true,
}

const channelFields = ['id', 'type', 'name', 'parentId', 'position'] as const
const roleFields = ['id', 'name', 'permissions', 'color', 'position', 'hoist', 'mentionable'] as const
const memberFields = ['name', 'nick', 'avatar', 'title', 'joinedAt'] as const

// Optional columns read back as SQL NULL. Only expose fields supplied by the platform.
function present<T extends object>(value: T) {
  for (const key in value) if (value[key] == null) delete value[key]
  return value
}

async function cachedUser(db: Database, platform: string, id: string) {
  const [row] = await db.get('im_users', { platform, id })
  if (row) return present(profile(row))
}

async function cachedMember(db: Database, platform: string, guildId: string, userId: string) {
  const [row] = await db.get('im_guild_members', { platform, guildId, userId })
  if (!row) return
  const member: SP.GuildMember = present(pick(row, memberFields))
  const user = await cachedUser(db, platform, userId)
  if (user) member.user = user
  if (row.roleIds) {
    const roles = row.roleIds.length
      ? await db.get('im_guild_roles', { platform, guildId, id: { $in: row.roleIds } })
      : []
    const byId = new Map<string, SP.GuildRole>()
    for (const { platform, guildId, permissions, ...role } of roles) {
      byId.set(role.id, present({ ...role, permissions: permissions == null ? undefined : BigInt(permissions) }))
    }
    member.roles = row.roleIds.map((id) => byId.get(id) ?? { id })
  }
  return member
}

export default class IMServer extends Service implements IM {
  static inject = ['database', 'satori', 'std:fs']
  declare ctx: Context

  readonly account = new Account(this)

  constructor(ctx: Context) {
    super(ctx, 'im')
    defineTables(ctx.database)
  }

  async [Service.init]() {
    const rows = await this.transaction(async (db) => {
      const rows = await db.join(['im_logins', 'im_users'], (login, user) =>
        Eval.and(Eval.eq(login.platform, user.platform), Eval.eq(login.selfId, user.id)),
      ).execute()
      if (!rows.some(({ im_logins }) => im_logins.platform === 'im')) {
        const id = randomUUID()
        const im_users = await db.create('im_users', { platform: 'im', id })
        const im_logins = await db.create('im_logins', { platform: 'im', selfId: id })
        rows.push({ im_logins, im_users })
      }
      return rows
    })
    for (const { im_logins: { platform }, im_users } of rows) {
      const user = present(profile(im_users))
      const login = this.account.bind(new Login(this, platform, user))
      if (platform === 'im') {
        const native = await this.ctx.use(Native, user)
        if (!native) throw new SapError('unavailable')
        login.source = native
        login.status = native.status
        login.features = native.features
      }
    }
    this.ctx.on('im/session', (event) => this.receive(event))
    attach(this)
  }

  async transaction<T>(run: (db: Database) => Promise<T>) {
    if (!this.ctx.fiber.isRunning) throw new SapError('unavailable')
    return this.ctx.database.withTransaction(run)
  }

  // Snapshot public fields before queueing. Neither a preview nor storage observes the adapter's mutable objects.
  project(source: Partial<SP.Event>): Partial<SP.Event> {
    const { message, operator, friend, role } = source
    const channel = source.channel ?? message?.channel
    const guild = source.guild ?? message?.guild
    const member = source.member ?? message?.member
    const user = source.user ?? message?.user ?? member?.user
    const data: Partial<SP.Event> = {}
    if (user) data.user = profile(user)
    if (channel?.id) data.channel = pick(channel, channelFields)
    if (guild?.id) data.guild = pick(guild, ['id', 'name', 'avatar'])
    if (operator) data.operator = profile(operator)
    if (role) data.role = pick(role, roleFields)
    if (friend) data.friend = { nick: friend.nick, user: friend.user ? profile(friend.user) : data.user }
    if (member) {
      data.member = pick(member, memberFields)
      if (member.user) data.member.user = member.user === user ? data.user : profile(member.user)
      if (member.roles) data.member.roles = member.roles.map((item) => pick(item, roleFields))
    }
    if (message) {
      data.message = {
        ...pick(message, ['id', 'timestamp', 'createdAt', 'updatedAt']),
        user: data.user, member: data.member, guild: data.guild, channel: data.channel,
        content: message.content ?? message.elements?.join(''),
      }
      if (message.quote) data.message.quote = this.project({ message: message.quote }).message
    }
    return data
  }

  private async save(
    db: Database, login: LoginIdentity, data: Partial<SP.Event> & { message?: SP.Message | Message },
    guildId?: string, userId?: string,
  ) {
    const { platform } = login
    const { user, operator, friend, channel, guild, member, role, message } = data
    if (channel) await db.upsert('im_channels', [{ ...login, ...channel }])
    if (guild) await db.upsert('im_guilds', [{ platform, ...guild }])
    if (friend?.user?.id) await db.upsert('im_friends', [{ ...login, userId: friend.user.id, nick: friend.nick }])
    if (user?.id) await db.upsert('im_users', [{ platform, ...user }])
    for (const other of [operator, member?.user, friend?.user]) {
      if (other?.id && other !== user) await db.upsert('im_users', [{ platform, ...other }])
    }
    guildId ??= guild?.id
    userId = member?.user?.id ?? user?.id ?? userId
    if (member && guildId && userId) {
      const roleIds = member.roles?.map((item) => item.id)
      await db.upsert('im_guild_members', [{ platform, guildId, userId, ...pick(member, memberFields), roleIds }])
    }
    if (guildId) {
      const roles = member?.roles ?? []
      for (const item of role ? [...roles, role] : roles) {
        await db.upsert('im_guild_roles', [{ platform, guildId, ...item, permissions: item.permissions?.toString() }])
      }
    }
    if (message && 'seq' in message) {
      const { uid, channelId, id, seq, syncFlag, dead, live, ...fields } = message
      const values = { seq, syncFlag, dead, live, userId: message.user.id, data: serialize({ id, ...fields }) }
      if (uid == null) {
        const row = await db.create('im_messages', { ...login, channelId, id, ...values })
        message.uid = row.uid
      } else {
        await db.set('im_messages', { uid }, values)
      }
    } else if (message?.quote) {
      await this.save(db, login, { ...message.quote, message: message.quote })
    }
  }

  // One writer owns the channel from the first lookup until publication.
  ingest(login: Login, key: ChannelKey, input: SP.Message[], event?: Partial<SP.Event>, anchor?: { side: Side; seq: bigint }) {
    const { platform, channelId } = key
    const { channels, revision } = login
    const create = event?.type === 'message-created'
    return login.queue('write', channelId, async () => {
      const db = this.ctx.database
      const head = channels.get(channelId)
      const unique = new Map<string, SP.Message>()
      for (const message of input) {
        if (!message.id) throw new SapError('unavailable')
        unique.set(message.id, message)
      }
      const ids = [...unique.keys()]
      const stored = await db.get('im_messages', { ...key, id: { $in: ids } })
      const known = new Map<string, Message>()
      for (const row of stored) if (row.seq != null) known.set(row.id, unpack(row))

      // Only a live predecessor or an explicit platform cursor proves adjacency.
      // Native history is complete even after a restart.
      if (create && !known.size) {
        let seq = head?.live
        if (seq == null && platform === 'im') {
          const [last] = await db.get('im_messages', { ...key, seq: { $gte: 0n } }, {
            fields: ['seq'], sort: { seq: 'desc' }, limit: 1,
          })
          seq = last?.seq
        }
        const time = input[0].createdAt ?? input[0].timestamp ?? event.timestamp!
        if (seq != null && time >= Number(seq >> 12n)) anchor = { side: 'after', seq }
      }

      const values = [...unique.values()]
      const neighbor = anchor && (head?.message(anchor.seq) ?? await this.at(key, anchor.seq))
      const include = neighbor && !unique.has(neighbor.id)
      if (include) {
        known.set(neighbor.id, neighbor)
        if (anchor!.side === 'before') values.push(neighbor)
        else values.unshift(neighbor)
      }
      const times = new Set<bigint>()
      for (const value of values) {
        if (known.has(value.id!)) continue
        const time = value.createdAt ?? value.timestamp ?? event?.timestamp
        if (time == null || !Number.isSafeInteger(time) || !value.user?.id) throw new SapError('unavailable')
        times.add(BigInt(time) << 12n)
      }
      const occupied = times.size ? await db.get('im_messages', {
        ...key, $or: [...times].map(base => ({ seq: { $gte: base, $lte: base + 4095n } })),
      }, ['seq']) : []
      const span = Span.observe(platform, channelId, values, known, new Set(occupied.map(row => row.seq!)), event)
      const messages = include ? span.data.filter(item => item.id !== neighbor.id) : span.data
      for (const row of stored) {
        if (row.seq != null) continue
        const recalled = messages.find(item => item.id === row.id)!
        recalled.uid = row.uid
        recalled.dead = true
      }

      const first = messages[0]
      const created = create && !known.get(first.id)?.live && !first.dead
      const preview = created && first.uid == null && first.user.id !== key.selfId && revision === login.revision
      if (!event && revision !== login.revision) throw new SapError('offline')
      if (revision === login.revision) span.stage(channels)
      if (preview) this.preview(login, channelId, first)

      let changed = false
      let broken = false
      try {
        await this.transaction(async db => {
          span.type = 'sync'
          const range = { $gt: span.front, $lt: span.back }
          if (span.data.length > 1) {
            const missing = await db.get('im_messages', {
              ...key, seq: range, id: { $nin: span.data.map(item => item.id) },
            }, { fields: ['seq'], limit: 1 })
            if (missing.length) {
              broken = true
              span.isolate()
              await db.set('im_messages', { ...key, seq: range }, { syncFlag: SyncFlag.ISOLATED })
            }
          }
          // The same message may bring a newer profile or channel name.
          if (event) {
            await this.save(db, login.identity, event)
            await db.upsert('im_conversations', [key])
          } else {
            for (const message of unique.values()) await this.save(db, login.identity, { ...message, message })
          }
          await this.saveEdges(db, key, span, known, broken)
          for (const message of span.changes(known)) {
            if (message.id === neighbor?.id && include) {
              await db.set('im_messages', { uid: message.uid }, { syncFlag: message.syncFlag })
            } else {
              changed = true
              await this.save(db, login.identity, { message })
            }
          }
          if (created && first.user.id !== key.selfId && !(await db.get('im_reads', key)).length) {
            await db.create('im_reads', { ...key, seq: first.seq - 1n })
          }
          // A page belongs to the connection that fetched it. Reject inside the
          // transaction so a reconnect during a write rolls back its resources too.
          if (!event && revision !== login.revision) throw new SapError('offline')
        })
      } catch (error) {
        span.type = 'local'
        if (preview) this.preview(login, channelId)
        throw error
      } finally {
        span.detach(channels)
      }
      if (!event && revision !== login.revision) throw new SapError('offline')
      if (revision === login.revision) {
        if (broken) {
          channels.delete(channelId)
          Span.restore(channels, platform, span.data)
        } else {
          span.publish(channels)
        }
        const latest = channels.get(channelId)!
        if (created && (latest.live == null || first.seq > latest.live)) {
          latest.live = first.seq
          if (latest.back === first.seq) latest.end = true
        }
      }
      for (const item of messages) {
        if (!item.dead) this.resources(login.identity, { ...(event ?? unique.get(item.id)), message: expose(item) })
      }
      const { channel, unreadCount } = await this.publish(key).catch(error => {
        if (preview) this.preview(login, channelId)
        throw error
      })
      if (event && !first.dead && (create ? created : changed)) {
        const message = expose(first)
        this.dispatch(create ? 'message-created' : 'message-updated', {
          login, channel, message, user: message.user, guild: message.guild, member: message.member,
          operator: event.operator, unreadCount,
        })
      }
      return messages
    })
  }

  private preview(login: Login, channelId: string, item?: Message) {
    const message = item && {
      id: item.id, user: { ...item.user }, content: item.content ?? '', createdAt: item.createdAt,
    }
    void this.ctx.parallel(this, 'im/message-preview', login.toJSON(), channelId, message)
      .catch(error => this.ctx.logger.error(error))
  }

  private async at(key: ChannelKey, seq: bigint) {
    const [row] = await this.ctx.database.get('im_messages', { ...key, seq })
    if (!row) throw new SapError('invalid_cursor')
    return unpack(row)
  }

  private async saveEdges(db: Database, key: ChannelKey, span: Span, known: Map<string, Message>, broken: boolean) {
    for (const side of ['before', 'after'] as const) {
      const edge = span.edge(side)
      if (!broken && known.has(edge.id)) continue
      const before = side === 'before'
      const seq = before ? { $lt: edge.seq } : { $gt: edge.seq }
      const [other] = await db.get('im_messages', { ...key, seq }, {
        fields: ['uid', 'syncFlag'], sort: { seq: before ? 'desc' : 'asc' }, limit: 1,
      })
      if (!other) continue
      const previous = other.syncFlag
      if (before) Span.split(other, edge)
      else Span.split(edge, other)
      if (other.syncFlag !== previous) await db.set('im_messages', { uid: other.uid }, { syncFlag: other.syncFlag })
    }
  }

  loadSpan(login: Login, key: ChannelKey, side: Side, anchor: bigint | undefined, limit: number) {
    const before = side === 'before'
    const seq = anchor == null ? { $gte: 0n } : before ? { $lte: anchor } : { $gte: anchor }
    const size = Math.max(64, limit + 2)
    return login.queue('write', key.channelId, async () => {
      const rows = await this.ctx.database.get('im_messages', { ...key, seq }, {
        sort: { seq: before ? 'desc' : 'asc' }, limit: size,
      })
      if (anchor != null && rows[0]?.seq !== anchor) throw new SapError('invalid_cursor')
      if (!rows.length) return
      if (before) rows.reverse()
      const tail = Span.restore(login.channels, key.platform, rows.map(unpack))
      const front = tail.find(rows[0].seq!)!
      if (before ? rows.length < size : anchor == null) front.start = true
      if (before ? anchor == null : rows.length < size) tail.end = true
      return before ? tail : front
    })
  }

  readMessage(login: Login, key: ChannelKey, value: string) {
    const seq = cursor(value)
    return login.queue('write', key.channelId, async () => {
      const message = await this.transaction(async db => {
        const [row] = await db.get('im_messages', { ...key, seq })
        if (!row) throw new SapError('unknown_message')
        const [old] = await db.get('im_reads', key)
        if (!old || old.seq < seq) await db.upsert('im_reads', [{ ...key, seq }])
        return expose(unpack(row))
      })
      const { channel, unreadCount } = await this.publish(key)
      this.dispatch('message-read', { login, channel, unreadCount, message, user: login.user })
      return { unreadCount }
    })
  }

  removeMessage(login: Login, key: ChannelKey, id: string, event?: Partial<SP.Event>) {
    return login.queue('write', key.channelId, async () => {
      const row = await this.transaction(async db => {
        if (event) {
          await this.save(db, login.identity, event)
          await db.upsert('im_conversations', [key])
        }
        const [old] = await db.get('im_messages', { ...key, id })
        if (old?.dead) return
        if (!old) return db.create('im_messages', { ...key, id, dead: true, live: false, syncFlag: SyncFlag.ISOLATED })
        await db.set('im_messages', { uid: old.uid }, { dead: true })
        return old
      })
      if (event) this.resources(login.identity, { ...event, message: undefined })
      if (!row) return
      const cached = row.seq != null && login.channels.get(key.channelId)?.message(row.seq)
      if (cached) cached.dead = true
      const { channel, unreadCount } = await this.publish(key)
      this.dispatch('message-deleted', {
        login, channel, message: { id, uid: String(row.uid) }, operator: event?.operator, unreadCount,
      })
    })
  }

  // Observers never own the transaction or delay the caller.
  resource(...args: ImResource) {
    if (!this.ctx.fiber.isRunning) return
    void this.ctx.parallel(this, 'im/resource', ...args).catch(error => this.ctx.logger.error(error))
  }

  resources(login: LoginIdentity, data: Partial<SP.Event>) {
    const { user, operator, channel, guild, friend, member, role, message } = data
    if (user) this.resource('user', user, login)
    for (const other of [operator, member?.user, friend?.user]) {
      if (other && other !== user) this.resource('user', other, login)
    }
    if (channel) this.resource('channel', channel, login)
    if (guild) this.resource('guild', guild, login)
    if (friend) this.resource('friend', friend, login)
    if (member) this.resource('member', member, login)
    if (role) this.resource('role', role, login)
    if (member?.roles) for (const item of member.roles) this.resource('role', item, login)
    if (message) this.resource('message', message, login)
    if (message?.quote) this.resources(login, { ...message.quote, message: message.quote })
  }

  async query(
    login: LoginIdentity,
    kind: 'user' | 'guild' | 'member' | 'friend' | 'channel',
    [id, userId]: (string | undefined)[],
    result?: SP.User | SP.Guild | SP.Channel | SP.GuildMember | SP.List<unknown>,
  ) {
    if (result) {
      const list = 'data' in result
      const rows = (list ? result.data : [result]).map(item => this.project({ [kind]: item }))
      await this.transaction(async db => {
        for (const row of rows) await this.save(db, login, row, id, list ? undefined : userId)
      })
      for (const row of rows) this.resources(login, row)
      return list ? { data: rows.map(row => row[kind]), next: result.next } : rows[0][kind]
    }
    const { platform, selfId } = login
    const data = await this.transaction(async (db) => {
      if (!id) throw new SapError('offline')
      if (kind === 'user') return cachedUser(db, platform, id)
      if (kind === 'member') return cachedMember(db, platform, id, userId!)
      if (kind === 'guild') {
        const [guild] = await db.get('im_guilds', { platform, id }, ['id', 'name', 'avatar'])
        if (guild) return present(guild)
      }
      if (kind === 'channel') {
        const [channel] = await db.get('im_channels', { platform, selfId, id }, [...channelFields])
        if (channel) return present(channel)
      }
    })
    if (!data) throw new SapError('offline')
    return data
  }

  async saveLogin(login: Login) {
    const user = profile(login.user)
    await this.transaction(async (db) => {
      await db.upsert('im_logins', [login.identity])
      await db.upsert('im_users', [{ platform: login.platform, ...user }])
    })
    this.resource('user', user, login.identity)
  }

  async conversationKeys(login: Login) {
    const rows = await this.transaction((db) => db.get('im_conversations', login.identity, ['channelId']))
    return rows.map(({ channelId }) => login.key(channelId))
  }

  async saveChannels(login: Login, channels: SP.Channel[], keys: ChannelKey[], peerId?: string) {
    const rows = channels.map(channel => pick(channel, channelFields))
    await this.transaction(async (db) => {
      if (rows.length) await db.upsert('im_channels', rows.map(row => ({ ...login.identity, ...row, peerId })))
      if (keys.length) await db.upsert('im_conversations', keys)
    })
    for (const row of rows) this.resource('channel', row, login.identity)
  }

  async pinConversation(key: ChannelKey, pinned: boolean) {
    const change = await this.transaction((db) => db.set('im_conversations', key, { pinned }))
    if (!change.matched) throw new SapError('unknown_channel')
  }

  private async summary(db: Database, key: ChannelKey, conversation?: Conversation): Promise<ConversationEntry> {
    const { platform, selfId, channelId } = key
    const login = this.account.logins[`${platform}:${selfId}`]
    if (!login) throw new SapError('unknown_login')
    if (!conversation) [conversation] = await db.get('im_conversations', key, ['pinned'])
    const [read] = await db.get('im_reads', key)
    const [last] = await db.get(
      'im_messages',
      { ...key, dead: false, seq: { $gte: 0n } },
      { sort: { seq: 'desc' }, limit: 1 },
    )
    const unreadCount = read
      ? await db
          .select('im_messages', { ...key, seq: { $gt: read.seq }, userId: { $ne: selfId }, dead: false, live: true })
          .execute((m) => Eval.count(m.uid))
      : 0
    const [row] = await db.get('im_channels', { platform, selfId, id: channelId })
    const channel: SP.Channel = row
      ? present(pick(row, channelFields))
      : { id: channelId, type: 0 }
    const user = row?.peerId ? (await cachedUser(db, platform, row.peerId)) ?? { id: row.peerId } : undefined
    return { login, conversation, channel, user, unreadCount, ...(last && { message: expose(unpack(last)) }) }
  }

  async getLoginList() {
    return this.account.logins.map((login) => login.toJSON())
  }

  getConversationList = () =>
    this.transaction(async (db) => {
      const data = []
      for (const { pinned, ...key } of await db.get('im_conversations', {}, { sort: { pinned: 'desc' } })) {
        data.push(await this.summary(db, key, { pinned }))
      }
      return { data }
    })

  async publish(key: ChannelKey): Promise<ConversationEntry> {
    const entry = await this.transaction((db) => this.summary(db, key))
    if (entry.conversation) this.dispatch('conversation-updated', entry)
    return entry
  }

  dispatch(type: keyof ImEvents, ...args: Parameters<ImHooks[keyof ImHooks]>) {
    if (!this.ctx.fiber.isRunning) return
    void this.ctx
      .parallel(this, `im/${type}` as keyof ImHooks, ...args)
      .catch((error) => this.ctx.logger.error(error))
  }

  async session(event: ImSession) {
    try {
      await this.ctx.parallel(this, 'im/session', event)
    } catch (error) {
      if (!event.result) throw error
      this.ctx.logger.warn('A session observer failed after the message was committed.')
    }
    return event.result
  }

  private async receive(event: ImSession) {
    const { type, timestamp, login: source } = event
    if (type === 'login-added' || type === 'login-updated' || type === 'login-removed') {
      return this.account.updateLogin(event)
    }
    const login = this.account.logins[`${source.platform}:${source.user?.id}`]
    if (!login) return
    const data = this.project(event)
    const { message, channel, user } = data
    if (message?.id && channel?.id) {
      const key = login.key(channel.id)
      if (type === 'message-deleted') return this.removeMessage(login, key, message.id, data)
      if (type === 'message-created' || type === 'message-updated') {
        // A reply can precede the send response. Never block the sender's own echo.
        if (user?.id !== login.user.id) await login.pending.get(`send:${channel.id}`)
        const [saved] = await this.ingest(login, key, [message], { ...data, type, timestamp })
        event.result = expose(saved)
        return
      }
    }
    await this.transaction(async (db) => {
      await this.save(db, login.identity, data)
      if (Object.hasOwn(recordedEvents, type)) {
        await db.create('im_events', { ...login.identity, type, timestamp, data: serialize(data) })
      }
    })
    this.resources(login.identity, data)
    if (channel?.id) await this.publish(login.key(channel.id))
  }
}

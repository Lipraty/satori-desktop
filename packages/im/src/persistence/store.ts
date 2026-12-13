import { Eval, type Database, type Query } from '@cordisjs/database'
import { SapError, SyncFlag } from '@satoriapp/protocol'
import { legacyReads, maxRead, migrateIdentities } from './migration.ts'
import { readChannel, readMessage, scoped, storeMember, type CachedChannel, type ChannelRow, type IncomingMessage,
  type MessageRow, type MessageScope, type Scope, type StoredMessage } from './rows.ts'
import { allocateSeq, decodeSeq, MAX_SEQ } from '../sequence.ts'
import { SpanList } from './span.ts'

export type { CachedChannel, IncomingMessage, MessageScope, StoredMessage } from './rows.ts'

function cacheKey({ selfId, platform, channelId }: MessageScope) {
  return JSON.stringify([platform, selfId, channelId])
}

const channelKey = ['source_id', 'platform', 'channel_id'] as const

export class MessageStore {
  private readonly db: Database
  onChange?: (scope: MessageScope) => void
  private readonly channels = new Map<string, { spans?: SpanList, pending?: Promise<void> }>()

  constructor(database: Database) {
    this.db = database
    database.extend('messages', {
      uid: 'bigint', source_id: 'text', platform: 'text', channel_id: 'text', id: 'text',
      seq: { type: 'bigint', nullable: true }, sync_flag: 'unsigned', dead: { type: 'boolean', initial: false },
      observed_live: { type: 'boolean', initial: true },
      user_id: 'text', user_name: 'text', content: 'text', created_at: 'unsigned',
      user: { type: 'json', nullable: true }, member: { type: 'json', nullable: true },
      guild: { type: 'json', nullable: true },
      updated_at: { type: 'unsigned', nullable: true },
    }, {
      primary: 'uid', autoInc: true,
      // Rebind the model's context on each mount without accumulating duplicate constraints.
      unique: database.tables.messages ? [] : [[...channelKey, 'id'], [...channelKey, 'seq']],
    })
    database.extend('chat_channels', {
      source_id: 'text', platform: 'text', channel_id: 'text', peer: { type: 'text', nullable: true },
      account_id: 'text', account_name: 'text', channel_name: 'text',
      kind: { type: 'text', nullable: true }, last_read_seq: { type: 'bigint', nullable: true },
      pinned: { type: 'boolean', initial: false }, listed: { type: 'boolean', initial: true },
      channel: { type: 'json', nullable: true },
    }, { primary: [...channelKey] })
    database.extend('im_store_meta', { key: 'text', value: 'text' }, { primary: 'key' })
  }

  private queued<T>(scope: MessageScope, run: (channel: { spans?: SpanList }) => Promise<T>) {
    const id = cacheKey(scope)
    let channel = this.channels.get(id)
    if (!channel) this.channels.set(id, channel = {})
    const task = channel.pending ? channel.pending.then(() => run(channel)) : run(channel)
    const release = () => { if (channel.pending === pending) channel.pending = undefined }
    const pending = task.then(release, release)
    channel.pending = pending
    return task
  }

  spans(scope: MessageScope) {
    return this.queued(scope, async channel => channel.spans ??= await this.db.withTransaction(async db => {
      const rows = await db.get('messages', { ...scoped(scope), seq: { $gte: 0n } }, { sort: { seq: 'asc' } })
      return new SpanList(rows.map(readMessage))
    }))
  }

  private read<T>(scope: MessageScope, query: (db: Database) => Promise<T>) {
    return this.queued(scope, () => this.db.withTransaction(query))
  }

  private write<T>(scope: MessageScope, mutate: (db: Database, key: Scope, changed: Set<bigint>) => Promise<T>) {
    return this.queued(scope, async channel => {
      const { result, rows } = await this.db.withTransaction(async db => {
        const key = scoped(scope)
        const changed = new Set<bigint>()
        const result = await mutate(db, key, changed)
        const rows = channel.spans && changed.size
          ? await db.get('messages', { ...key, seq: { $in: [...changed] } }, { sort: { seq: 'asc' } })
          : undefined
        return { result, rows }
      })
      if (rows) channel.spans!.replace(rows.map(readMessage))
      this.onChange?.(scope)
      return result
    })
  }

  async ingestBatch(scope: MessageScope, messages: readonly IncomingMessage[]) {
    if (!messages.length) return []
    return this.write(scope, async (db, key, changed) => {
      const ids = await this.writeBatch(db, key, messages, changed)
      if (!ids.length) return []
      const rows = await db.get('messages', { ...key, id: { $in: ids } }, { sort: { seq: 'asc' } })
      return rows.map(readMessage)
    })
  }

  ingestSent(scope: MessageScope, messages: readonly IncomingMessage[], options?: { partial?: boolean }) {
    return this.write(scope, async (db, key, changed) => {
      if (options?.partial) {
        // Unknown results may separate confirmed messages or hide their order.
        for (const message of messages) await this.writeBatch(db, key, [message], changed)
      } else {
        await this.writeBatch(db, key, messages, changed)
      }
      const rows = await db.get('messages', { ...key, id: { $in: messages.map(({ id }) => id) } }, { sort: { seq: 'asc' } })
      const created = await this.observeCreation(db, key, rows)
      return rows.map(row => ({ message: readMessage(row), created: created.has(row.id) }))
    })
  }

  ingestHistory(scope: MessageScope, messages: readonly IncomingMessage[], stitchAnchor?: string) {
    if (!messages.length) return
    return this.write(scope, (db, key, changed) => this.writeBatch(db, key, messages, changed, stitchAnchor ? { stitchAnchor } : undefined))
  }

  ingestLive(scope: MessageScope, message: IncomingMessage) {
    return this.write(scope, async (db, key, changed) => {
      await this.writeBatch(db, key, [message], changed)
      const [row] = await db.get('messages', { ...key, id: message.id })
      const created = !row.dead && !row.observed_live
      if (created) await db.set('messages', { ...key, id: row.id }, { observed_live: true })
      const [channel] = await db.get('chat_channels', key, ['last_read_seq'])
      const incoming = !row.dead && row.user_id !== scope.selfId
      if (incoming && channel && channel.last_read_seq == null) {
        // Treat cached history as read until an incoming event establishes the watermark.
        channel.last_read_seq = row.seq! - 1n
        await db.set('chat_channels', key, { last_read_seq: channel.last_read_seq })
      }
      return { message: readMessage(row), created,
        unreadCount: incoming ? await this.countUnread(db, key, scope.selfId, channel) : undefined }
    })
  }

  private async observeCreation(db: Database, key: Scope, rows: MessageRow[]) {
    // History can prefetch a just-sent message to preserve its upstream order. Let
    // whichever live path sees it first claim the creation event in this transaction.
    const unseen = new Set<string>()
    for (const row of rows) if (!row.dead && !row.observed_live) unseen.add(row.id)
    if (unseen.size) await db.set('messages', { ...key, id: { $in: [...unseen] } }, { observed_live: true })
    return unseen
  }

  private async writeBatch(db: Database, key: Scope, messages: readonly IncomingMessage[], changed: Set<bigint>,
    options?: { stitchAnchor?: string }) {
    const existing = await db.get('messages', { ...key, id: { $in: messages.map(({ id }) => id) } },
      ['id', 'seq', 'user_id', 'user', 'member', 'guild', 'content', 'updated_at'])
    const byId = new Map(existing.map(row => [row.id, row]))
    const seqs = await this.allocateBatch(db, key, messages, messages.map(({ id }) => byId.get(id)?.seq ?? undefined))
    const added = new Set<bigint>()
    const updated: string[] = []
    for (const [i, { id, user, member, guild, content, createdAt, updatedAt }] of messages.entries()) {
      if (id === options?.stitchAnchor) continue
      const current = byId.get(id)
      const resource = current?.user_id === user.id && current.user ? { ...current.user, ...user } : user
      const priorGuild = current?.guild
      const priorMember = current && current.user_id === user.id && (!guild || !priorGuild || priorGuild.id === guild.id)
        ? current.member : undefined
      const memberResource = member ? { ...priorMember, ...storeMember(member) } : priorMember
      const guildResource = guild ? priorGuild?.id === guild.id ? { ...priorGuild, ...guild } : guild : priorGuild
      const previous = current?.updated_at ?? null
      const stale = previous !== null && (updatedAt == null || updatedAt < previous)
      const data = { user_id: user.id, user_name: resource.name ?? user.id, user: resource,
        member: memberResource ?? null, guild: guildResource ?? null,
        content: stale ? current!.content : content ?? current?.content ?? '',
        updated_at: stale ? previous : updatedAt ?? null }
      const seq = seqs[i]
      if (current?.seq == null) {
        const position = { seq, sync_flag: SyncFlag.ISOLATED, created_at: createdAt }
        if (current) await db.set('messages', { ...key, id }, { ...data, ...position })
        else await db.create('messages', { ...key, ...data, ...position, id, observed_live: false,
          member: memberResource, guild: guildResource, updated_at: updatedAt })
        added.add(seq)
      } else {
        if (current.content === data.content && previous === data.updated_at
          && JSON.stringify(current.user) === JSON.stringify(resource)
          && JSON.stringify(current.member) === JSON.stringify(memberResource)
          && JSON.stringify(current.guild) === JSON.stringify(guildResource)) continue
        await db.set('messages', { ...key, id }, data)
      }
      changed.add(seq)
      updated.push(id)
    }
    if (messages.length > 1) await this.connect(db, key, messages, seqs, added, changed)
    return updated
  }

  private async connect(db: Database, key: Scope, messages: readonly IncomingMessage[], seqs: bigint[],
    added: Set<bigint>, changed: Set<bigint>) {
    const front = seqs[0]
    const back = seqs[seqs.length - 1]
    const older = await this.position(db, key, { $lt: front }, 'desc')
    const newer = await this.position(db, key, { $gt: back })
    const rows = await db.get('messages', { ...key, seq: { $gte: front, $lte: back } },
      { fields: ['id', 'seq', 'sync_flag'], sort: { seq: 'asc' } })
    if (older) rows.unshift(older)
    if (newer) rows.push(newer)
    const covered = new Set(messages.map(({ id }) => id))
    const oldest: bigint[] = []
    const newest: bigint[] = []
    let left = -1
    let right = -1
    for (let i = 0; i < rows.length - 1; i++) {
      const a = rows[i], b = rows[i + 1]
      const aSeq = a.seq!, bSeq = b.seq!
      if (!added.has(aSeq)) left = i
      if (right <= i) {
        right = i + 1
        while (right < rows.length && added.has(rows[right].seq!)) right++
      }
      // A page containing both neighbors, or an existing edge being subdivided, proves continuity.
      if (!(covered.has(a.id) && covered.has(b.id))
        && !(left >= 0 && right < rows.length && !(rows[left].sync_flag & SyncFlag.NEWEST)
          && !(rows[right].sync_flag & SyncFlag.OLDEST))) continue
      if (a.sync_flag & SyncFlag.NEWEST) { newest.push(aSeq); changed.add(aSeq) }
      if (b.sync_flag & SyncFlag.OLDEST) { oldest.push(bSeq); changed.add(bSeq) }
    }
    for (const [flag, seq] of [[SyncFlag.OLDEST, oldest], [SyncFlag.NEWEST, newest]] as const) {
      if (seq.length) await db.set('messages', { ...key, seq: { $in: seq } },
        row => ({ sync_flag: Eval.subtract(row.sync_flag, flag) }))
    }
  }

  private async position(db: Database, key: Scope, seq?: Query.FieldExpr<bigint>, direction: 'asc' | 'desc' = 'asc') {
    const [row] = await db.get('messages', { ...key, seq: seq ?? { $gte: 0n } },
      { fields: ['id', 'seq', 'sync_flag', 'created_at'], sort: { seq: direction }, limit: 1 })
    return row as (typeof row & { seq: bigint }) | undefined
  }

  private async allocateBatch(db: Database, key: Scope, messages: readonly IncomingMessage[], known: (bigint | undefined)[]) {
    const before = (seq: bigint) => this.position(db, key, { $lt: seq }, 'desc')
    const after = (seq: bigint) => this.position(db, key, { $gt: seq })
    const spanEnd = async (seq: bigint) => {
      const [row] = await db.get('messages', { ...key, seq: { $gte: seq }, sync_flag: { $bitsAllSet: SyncFlag.NEWEST } },
        { fields: ['seq'], sort: { seq: 'asc' }, limit: 1 })
      return row.seq!
    }
    const step = async (seq: bigint, delta: bigint) => {
      while ((await db.get('messages', { ...key, seq }, ['seq'])).length) seq += delta
      return seq
    }
    const seqs = known.slice() as bigint[]
    for (let i = 0; i < known.length;) {
      if (known[i] !== undefined) {
        if (i > 0 && known[i]! <= seqs[i - 1]) throw new Error('Satori history conflicts with the stored message order.')
        i++
        continue
      }

      const start = i
      while (i < known.length && known[i] === undefined) i++
      const end = i
      let left: bigint | undefined = seqs[start - 1]
      let right = known[end]
      if (left === undefined && right !== undefined) {
        for (let j = end - 1; j >= start; j--) {
          right = seqs[j] = await step(allocateSeq(messages[j].createdAt, { side: 'right', seq: right }), -1n)
        }
        continue
      }

      if (left === undefined) {
        // No shared ID anchors this page. Place its rows in chronological gaps without
        // squeezing the entire page to one side of an unrelated cached span.
        const first = allocateSeq(messages[start].createdAt)
        const prev = await before(first + 1n)
        if (prev) left = (prev.sync_flag & SyncFlag.NEWEST) ? prev.seq : await spanEnd(prev.seq)
        let next = await (left === undefined ? this.position(db, key) : after(left))
        for (let j = start; j < end; j++) {
          const timestamp = messages[j].createdAt
          let isolated = j === start
          while (next && (next.created_at <= timestamp || (left !== undefined && next.seq - left <= 1n))) {
            left = await spanEnd(next.seq)
            next = await after(left)
            isolated = true
          }
          let seq = allocateSeq(timestamp, isolated ? undefined : { side: 'left', seq: left! })
          if (left !== undefined && seq <= left) seq = allocateSeq(decodeSeq(left).timestamp + 1)
          if (next && seq >= next.seq) seq = next.seq - 1n
          left = seqs[j] = seq
        }
        continue
      }

      // Reserve one free key per message below the right anchor before placing preferred keys.
      // In the rare case that fixed keys leave no room, roll back instead of renumbering them.
      if (right !== undefined) {
        let latest = right
        for (let j = end - 1; j >= start; j--) {
          latest = await step(latest - 1n, -1n)
          seqs[j] = latest
        }
        if (left !== undefined && seqs[start] <= left) throw new Error('Not enough sequence space between stored messages.')
      }
      for (let j = start; j < end; j++) {
        const preferred = allocateSeq(messages[j].createdAt, { side: 'left', seq: left })
        const seq = right !== undefined && preferred > seqs[j] ? seqs[j] : preferred
        left = seqs[j] = await step(seq, 1n)
      }
    }
    return seqs
  }

  getMessage(scope: MessageScope, messageId: string) {
    return this.read(scope, async db => {
      const [row] = await db.get('messages', { ...scoped(scope), id: messageId })
      return row?.seq != null ? readMessage(row) : undefined
    })
  }

  markDead(scope: MessageScope, messageId: string) {
    return this.write(scope, async (db, key, changed) => {
      const [row] = await db.get('messages', { ...key, id: messageId }, ['uid', 'seq', 'dead'])
      if (row?.dead) return
      if (row) {
        await db.set('messages', { ...key, id: messageId }, { dead: true })
        if (row.seq != null) changed.add(row.seq)
        return String(row.uid)
      }
      // Reserve the ID now; assign its sequence when a history page reveals its position.
      const { uid } = await db.create('messages', {
        ...key, id: messageId, dead: true, sync_flag: SyncFlag.ISOLATED,
      })
      return String(uid)
    })
  }

  listMessages(scope: MessageScope, { includeDead = false, limit = 50, before }: {
    includeDead?: boolean
    limit?: number
    before?: bigint
  } = {}) {
    return this.read(scope, async db => {
      const rows = await db.get('messages', {
        ...scoped(scope), seq: { $gte: 0n, ...(before !== undefined && { $lt: before }) }, ...(!includeDead && { dead: false }),
      }, { sort: { seq: 'desc' }, limit: limit + 1 })
      const hasMore = rows.length > limit
      if (hasMore) rows.pop()
      return { data: rows.reverse().map(readMessage), hasMore }
    })
  }

  private countUnread(db: Database, key: Scope, selfId: string, channel?: Pick<ChannelRow, 'last_read_seq'>) {
    if (channel?.last_read_seq == null) return 0
    return db.select('messages', {
      ...key, dead: false, user_id: { $ne: selfId }, seq: { $gt: channel.last_read_seq },
    }).execute(row => Eval.count(row.uid))
  }

  unreadCount(scope: MessageScope) {
    const key = scoped(scope)
    return this.read(scope, async db => {
      const [channel] = await db.get('chat_channels', key, ['last_read_seq'])
      return this.countUnread(db, key, scope.selfId, channel)
    })
  }

  async conversationStates(scopes: readonly MessageScope[]) {
    if (!scopes.length) return []
    // Include writes already queued for any channel before taking one consistent snapshot.
    await Promise.all(scopes.map(scope => this.channels.get(cacheKey(scope))?.pending))
    return this.db.withTransaction(async db => {
      const states = []
      for (const scope of scopes) {
        const key = scoped(scope)
        const [channel] = await db.get('chat_channels', key, ['last_read_seq', 'pinned'])
        const [last] = await db.get('messages', { ...key, seq: { $gte: 0n }, dead: false },
          { sort: { seq: 'desc' }, limit: 1 })
        states.push({
          pinned: channel?.pinned ?? false,
          unreadCount: await this.countUnread(db, key, scope.selfId, channel),
          ...(last && { lastMessage: readMessage(last) }),
        })
      }
      return states
    })
  }

  setPinned(scope: MessageScope, pinned: boolean) {
    return this.write(scope, async (db, key) => {
      await db.set('chat_channels', key, { pinned })
    })
  }

  markRead(scope: MessageScope, seq: bigint) {
    if (seq < 0n || seq > MAX_SEQ) throw new SapError('invalid_cursor')
    return this.write(scope, async (db, key) => {
      const [message] = await db.get('messages', { ...key, seq })
      if (!message) throw new SapError('unknown_message')
      const [channel] = await db.get('chat_channels', key, ['last_read_seq'])
      if (!channel) {
        // Reading a channel's history does not add it to the conversation list.
        await db.create('chat_channels', { ...key, account_id: scope.selfId, account_name: scope.selfId,
          channel_name: scope.channelId, listed: false, last_read_seq: seq })
        return { message: readMessage(message), unreadCount: await this.countUnread(db, key, scope.selfId, { last_read_seq: seq }) }
      }
      if (channel.last_read_seq == null || seq > channel.last_read_seq) {
        await db.set('chat_channels', key, { last_read_seq: seq })
        channel.last_read_seq = seq
      }
      return { message: readMessage(message), unreadCount: await this.countUnread(db, key, scope.selfId, channel) }
    })
  }

  async initialize(): Promise<CachedChannel[]> {
    return this.db.withTransaction(async db => {
      const [version] = await db.get('im_store_meta', { key: 'login-identity' })
      if (!version) await migrateIdentities(db)
      const rows = await db.get('chat_channels', { listed: true }, { sort: { source_id: 'asc', platform: 'asc', channel_id: 'asc' } })
      return rows.map(readChannel)
    })
  }

  rememberChannel(channel: CachedChannel) {
    const { peer, kind, selfId, selfName, channelName } = channel
    return this.db.withTransaction(async db => {
      const key = scoped(channel)
      const [current] = await db.get('chat_channels', key)
      const resource = channel.channel ? { ...current?.channel, ...channel.channel } : current?.channel
      await db.upsert('chat_channels', [{
        ...key, ...(peer != null && { peer }), ...(kind && { kind }), ...(resource && { channel: resource }),
        account_id: selfId, account_name: selfName, channel_name: channelName, listed: true,
      }])
      // Separate legacy read rows can predate creation of the channel cache row.
      const read = legacyReads(db, key)?.rows[0]
      const seq = maxRead(current?.last_read_seq, read?.last_read_seq)
      if (seq !== undefined && seq !== current?.last_read_seq) await db.set('chat_channels', key, { last_read_seq: seq })
    })
  }
}

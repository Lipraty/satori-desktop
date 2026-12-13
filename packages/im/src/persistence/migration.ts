import type { Database } from '@cordisjs/database'
import SQLite from '@cordisjs/database-sqlite'
import { SyncFlag } from '@satoriapp/protocol'
import { MAX_SEQ } from '../sequence.ts'
import { sourceKey, type ChannelRow, type Scope } from './rows.ts'

export function maxRead(...seqs: (bigint | null | undefined)[]) {
  let highest: bigint | undefined
  for (const seq of seqs) if (seq != null && (highest === undefined || seq > highest)) highest = seq
  return highest
}

interface LegacyRead extends Scope {
  last_read_seq: bigint | null
}

export function legacyReads(db: Database, scope?: Scope) {
  const driver = db.select('chat_channels').driver
  if (!(driver instanceof SQLite)) return
  const sqlite = driver.db
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'chat_reads'").get()) return
  const select = sqlite.prepare(`SELECT source_id, platform, channel_id, last_read_seq FROM chat_reads${
    scope ? ' WHERE source_id = ? AND platform = ? AND channel_id = ?' : ''}`)
  select.setReadBigInts(true)
  return {
    rows: (scope ? select.all(scope.source_id, scope.platform, scope.channel_id) : select.all()) as unknown as LegacyRead[],
    stage: sqlite.prepare('UPDATE chat_reads SET source_id = ? WHERE source_id = ? AND platform = ?'),
    remove: sqlite.prepare('DELETE FROM chat_reads WHERE source_id = ? AND platform = ? AND channel_id = ?'),
    upsert: sqlite.prepare(`INSERT INTO chat_reads (source_id, platform, channel_id, last_read_seq) VALUES (?, ?, ?, ?)
      ON CONFLICT (source_id, platform, channel_id) DO UPDATE SET last_read_seq = excluded.last_read_seq`),
  }
}

function translateRead(seq: bigint | undefined, positions: readonly (readonly [bigint, bigint])[]) {
  if (seq === undefined || !positions.length) return seq
  let result: bigint | undefined
  for (const [oldSeq, newSeq] of positions) {
    if (oldSeq > seq) break
    result = newSeq
  }
  return result ?? positions[0][1] - 1n
}

export async function migrateIdentities(db: Database) {
  const rows = await db.get('chat_channels', {})
  const reads = legacyReads(db)
  const sources = new Map<string, {
    source: string, platform: string, self?: string, temporary?: string, channels: ChannelRow[], reads: LegacyRead[]
  }>()
  const used = new Set<string>()
  const group = (source: string, platform: string) => {
    const key = JSON.stringify([source, platform])
    let value = sources.get(key)
    if (!value) sources.set(key, value = { source, platform, channels: [], reads: [] })
    used.add(source)
    return value
  }
  for (const row of rows) {
    const value = group(row.source_id, row.platform)
    if (!row.account_id || (value.self !== undefined && value.self !== row.account_id)) {
      throw new Error(`Cannot migrate ambiguous login identity for ${row.platform} source ${row.source_id}.`)
    }
    value.self = row.account_id
    value.channels.push(row)
  }
  for (const row of await db.select('messages').groupBy(['source_id', 'platform']).execute()) group(row.source_id, row.platform)
  for (const row of reads?.rows ?? []) group(row.source_id, row.platform).reads.push(row)
  for (const value of sources.values()) {
    if (value.self === undefined) {
      throw new Error(`Cannot determine login identity for ${value.platform} source ${value.source}.`)
    }
    let encoded: unknown
    try { encoded = JSON.parse(value.source) } catch {}
    if (Array.isArray(encoded) && encoded.length === 2 && typeof encoded[0] === 'string'
      && typeof encoded[1] === 'string' && encoded[1] !== value.self) {
      throw new Error(`Cannot migrate conflicting login identity for ${value.platform} source ${value.source}.`)
    }
  }

  // Stage every old source first: a legacy source can itself equal another login's
  // canonical key. No final key may be overwritten while identities are resolved.
  let serial = 0
  for (const value of sources.values()) {
    let temporary: string
    do temporary = JSON.stringify(['@satoriapp/im/migration', serial++])
    while (used.has(temporary))
    used.add(temporary)
    value.temporary = temporary
    const source = { source_id: value.source, platform: value.platform }
    await db.set('messages', source, { source_id: temporary })
    if (value.channels.length) {
      await db.upsert('chat_channels', value.channels.map(row => ({ ...row, source_id: temporary })))
      await db.remove('chat_channels', source)
    }
    reads?.stage.run(temporary, value.source, value.platform)
  }

  // Prefer an already-canonical copy, then use a stable source order. The account
  // row, never the adapter/spec name in source_id, proves the login identity.
  const ordered = [...sources.values()].sort((a, b) => {
    const ac = a.source === sourceKey(a.self!)
    const bc = b.source === sourceKey(b.self!)
    return Number(bc) - Number(ac) || a.source.localeCompare(b.source)
  })
  const readMap = new Map((reads?.rows ?? []).map(row => [JSON.stringify([row.source_id, row.platform, row.channel_id]), row]))
  const migratedReads = new Map<string, LegacyRead>()
  for (const value of ordered) {
    const source = { source_id: value.temporary!, platform: value.platform }
    const target = { source_id: sourceKey(value.self!), platform: value.platform }
    const channels = await db.get('chat_channels', source)
    const messageChannels = await db.select('messages', source).groupBy('channel_id').execute()
    const ids = new Set([...channels.map(row => row.channel_id), ...messageChannels.map(row => row.channel_id),
      ...value.reads.map(row => row.channel_id)])
    for (const channelId of ids) {
      const legacy = { ...source, channel_id: channelId }
      const canonical = { ...target, channel_id: channelId }
      const [oldChannel] = await db.get('chat_channels', legacy)
      const [newChannel] = await db.get('chat_channels', canonical)
      const oldRead = readMap.get(JSON.stringify([value.source, value.platform, channelId]))
      const targetRead = migratedReads.get(JSON.stringify([target.source_id, value.platform, channelId]))
      const positions = await mergeMessages(db, legacy, canonical)
      const watermark = maxRead(newChannel?.last_read_seq, targetRead?.last_read_seq,
        translateRead(maxRead(oldChannel?.last_read_seq, oldRead?.last_read_seq), positions))
      await db.set('messages', legacy, { source_id: target.source_id })
      if (oldChannel) {
        const channel = {
          ...oldChannel, ...newChannel, source_id: target.source_id,
          peer: newChannel?.peer ?? oldChannel.peer, kind: newChannel?.kind ?? oldChannel.kind,
          channel: newChannel?.channel && oldChannel.channel
            ? { ...oldChannel.channel, ...newChannel.channel } : newChannel?.channel ?? oldChannel.channel,
          pinned: !!(newChannel?.pinned || oldChannel.pinned), ...(watermark !== undefined && { last_read_seq: watermark }),
        }
        await db.upsert('chat_channels', [channel])
        await db.remove('chat_channels', legacy)
      } else if (newChannel && watermark !== undefined) {
        await db.set('chat_channels', canonical, { last_read_seq: watermark })
      }
      if (oldRead) {
        reads!.remove.run(source.source_id, source.platform, channelId)
        reads!.upsert.run(target.source_id, target.platform, channelId, watermark ?? null)
        migratedReads.set(JSON.stringify([target.source_id, target.platform, channelId]),
          { ...canonical, last_read_seq: watermark ?? null })
      }
    }
  }
  await db.create('im_store_meta', { key: 'login-identity', value: '1' })
}

async function mergeMessages(db: Database, legacy: Scope, target: Scope): Promise<Array<readonly [bigint, bigint]>> {
  const current = await db.get('messages', target, { sort: { seq: 'asc' } })
  if (!current.length) return []
  const previous = await db.get('messages', legacy, { sort: { seq: 'asc' } })
  const ordered = previous.filter((row): row is typeof row & { seq: bigint } => row.seq != null)

  const byId = new Map(current.map(row => [row.id, row]))
  const used = new Set(current.flatMap(row => row.seq == null ? [] : [row.seq.toString()]))
  const assigned = new Map<bigint, bigint>()
  const mappedUid = new Map<bigint, bigint>()
  for (const row of previous) {
    const duplicate = byId.get(row.id)
    mappedUid.set(row.uid, duplicate?.uid ?? row.uid)
    if (duplicate?.seq != null && row.seq != null) assigned.set(row.uid, duplicate.seq)
    if (duplicate?.seq != null && row.seq != null && duplicate.user_id && row.user_id && duplicate.user_id !== row.user_id) {
      throw new Error(`Cannot merge conflicting observations of message ${row.id}.`)
    }
  }

  // Existing target positions are fixed. Reserve enough free positions between
  // shared-message anchors, then retain each old key whenever it fits. If the
  // two observed orders cannot coexist, roll the entire migration back.
  let left = -1n
  for (let i = 0; i < ordered.length;) {
    const fixed = assigned.get(ordered[i].uid)
    if (fixed !== undefined) {
      if (fixed <= left) throw new Error('Cannot merge conflicting message orders.')
      left = fixed
      i++
      continue
    }
    const start = i
    while (i < ordered.length && !assigned.has(ordered[i].uid)) i++
    let right = i < ordered.length ? assigned.get(ordered[i].uid)! : MAX_SEQ + 1n
    const latest: bigint[] = []
    for (let j = i - 1; j >= start; j--) {
      do right--
      while (right >= 0n && used.has(right.toString()))
      if (right <= left) throw new Error('Not enough sequence space to merge message history.')
      latest[j] = right
    }
    for (let j = start; j < i; j++) {
      let seq = ordered[j].seq > left ? ordered[j].seq : left + 1n
      if (seq > latest[j]) seq = latest[j]
      while (used.has(seq.toString())) seq++
      if (seq > latest[j]) throw new Error('Not enough sequence space to merge message history.')
      assigned.set(ordered[j].uid, seq)
      used.add(seq.toString())
      left = seq
    }
  }

  const duplicates = previous.filter(row => byId.has(row.id))
  const distinct = previous.filter(row => !byId.has(row.id))
  const moved = distinct.filter(row => row.seq != null)
  // A reassigned position may be occupied by a duplicate in the staged source.
  if (duplicates.length) await db.remove('messages', { uid: { $in: duplicates.map(row => row.uid) } })
  const shifted = moved.filter(row => assigned.get(row.uid) !== row.seq)
  if (shifted.length) await db.set('messages', { uid: { $in: shifted.map(row => row.uid) } }, { seq: null })
  for (const row of shifted) await db.set('messages', { uid: row.uid }, { seq: assigned.get(row.uid)! })

  for (const row of duplicates) {
    const existing = byId.get(row.id)!
    const preferOld = existing.seq == null && row.seq != null
      || row.updated_at != null && (existing.updated_at == null || row.updated_at > existing.updated_at)
    const preferred = preferOld ? row : existing
    const other = preferOld ? existing : row
    const update = {
      dead: row.dead || existing.dead, observed_live: row.observed_live || existing.observed_live,
      user_id: preferred.user_id, user_name: preferred.user_name,
      user: preferred.user_id === other.user_id && preferred.user && other.user
        ? { ...other.user, ...preferred.user } : preferred.user ?? other.user ?? null,
      member: preferred.member && other.member ? { ...other.member, ...preferred.member } : preferred.member ?? other.member ?? null,
      guild: preferred.guild && other.guild ? { ...other.guild, ...preferred.guild } : preferred.guild ?? other.guild ?? null,
      content: preferred.content, created_at: preferred.created_at, updated_at: preferred.updated_at ?? null,
      ...(existing.seq == null && row.seq != null && { seq: assigned.get(row.uid)! }),
    }
    await db.set('messages', { uid: existing.uid }, update)
    Object.assign(existing, update)
  }

  // Keep only continuity proven by adjacent survivors in at least one original
  // source. A collision or interleaving alone cannot establish a span edge.
  const edges = new Set<string>()
  for (const rows of [previous, current]) {
    const positioned = rows.filter(row => row.seq != null)
    for (let i = 1; i < positioned.length; i++) {
      const a = positioned[i - 1], b = positioned[i]
      if (!(a.sync_flag & SyncFlag.NEWEST) && !(b.sync_flag & SyncFlag.OLDEST)) {
        edges.add(JSON.stringify([String(mappedUid.get(a.uid) ?? a.uid), String(mappedUid.get(b.uid) ?? b.uid)]))
      }
    }
  }
  const survivors = [
    ...current.filter((row): row is typeof row & { seq: bigint } => row.seq != null),
    ...moved.map(row => ({ ...row, seq: assigned.get(row.uid)! })),
  ].sort((a, b) => a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0)
  const flags: bigint[][] = [[], [], [], []]
  let oldest = true
  for (let i = 0; i < survivors.length; i++) {
    const row = survivors[i]
    const next = survivors[i + 1]
    const newest = !next || !edges.has(JSON.stringify([String(row.uid), String(next.uid)]))
    const flag = (oldest ? SyncFlag.OLDEST : 0) | (newest ? SyncFlag.NEWEST : 0)
    if (row.sync_flag !== flag) flags[flag].push(row.uid)
    oldest = newest
  }
  for (const [sync_flag, uid] of flags.entries()) {
    if (uid.length) await db.set('messages', { uid: { $in: uid } }, { sync_flag })
  }
  return ordered.map(row => [row.seq, assigned.get(row.uid)!] as const)
}

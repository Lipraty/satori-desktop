import { SapError, type BidiList, type Direction, type Login, type Message, type MessagePage, type Methods, type Order } from '@satoriapp/protocol'
import { unsupported } from '../satori.ts'
import { lowerBound, type Side, type Span, type SpanList } from '../persistence/span.ts'
import type { MessageScope, IncomingMessage, MessageStore, StoredMessage } from '../persistence/store.ts'
import { incoming } from './message.ts'

export interface HistorySource extends Pick<Methods, 'getMessageList'>, Pick<Login, 'features'> {
  active(): boolean
}

interface Query {
  next?: string
  direction?: Direction
  limit?: number
  order?: Order
}

const upstreamLimit = 50
const pageBudget = 4
const latestToken = 'latest'
const unavailable = 'Could not load more history. Try again.'
const stalled = 'History pagination did not advance. Try again.'

interface Gap {
  cursor?: string
  replay?: boolean
  adjacent?: boolean
  done?: boolean
}

interface Boundary {
  span: Span
  row: StoredMessage
  gap: Gap
}

interface FetchAttempt {
  side: Side
  cursor?: string
  replay: boolean
  adjacent: boolean
  other?: bigint
}

interface Window {
  data: StoredMessage[]
  error?: string
  boundary?: Boundary
  cursor?: string
}

interface History {
  latest: Gap
  before: Map<string, Gap>
  after: Map<string, Gap>
  primed?: boolean
  pending?: Promise<void>
}

export function messageCursor(cursor: string) {
  if (typeof cursor !== 'string' || !/^-?\d{1,19}$/.test(cursor)) throw new SapError('invalid_cursor')
  const seq = BigInt(cursor)
  if (BigInt.asIntN(64, seq) !== seq) throw new SapError('invalid_cursor')
  return seq
}

function options({ direction = 'before', order = 'asc', limit = 50, next }: Query) {
  if (!Number.isSafeInteger(limit) || limit < 1 || (order !== 'asc' && order !== 'desc')
    || (direction !== 'before' && direction !== 'after' && direction !== 'around')) throw new SapError('invalid_request')
  if (direction !== 'before' && (next === undefined || next === latestToken)) throw new SapError('invalid_cursor')
  const anchor = next === undefined || next === latestToken ? undefined : messageCursor(next)
  return { direction, order, limit: Math.min(200, limit), anchor }
}

function edge(span: Span, side: Side) {
  return side === 'before' ? span.data[0] : span.data.at(-1)!
}

function gapOf(history: History, side: Side, id: string) {
  const gaps = history[side]
  let gap = gaps.get(id)
  if (!gap) gaps.set(id, gap = {})
  return gap
}

function scan(spans: SpanList, side: Side, seq: bigint | undefined, limit: number, history?: History, offline = false): Window {
  const before = side === 'before'
  let span = seq === undefined ? spans.tail : spans.seek(seq, side)
  let index = !span ? 0 : seq === undefined ? span.data.length - 1 : lowerBound(span.data, seq, before) - Number(before)
  const data: StoredMessage[] = []
  while (span) {
    for (; index >= 0 && index < span.data.length; index += before ? -1 : 1) {
      const row = span.data[index]
      if (row.dead) continue
      if (data.length === limit) return { data, cursor: data.at(-1)?.seq ?? String(seq) }
      data.push(row)
    }
    const row = edge(span, side)
    if (history) {
      const gap = gapOf(history, side, row.id)
      if (!gap.done) return { data, boundary: { span, row, gap }, cursor: row.seq }
    }
    span = before ? span.prev : span.next
    if (offline && span && data.length) {
      // Keep older local history reachable without asserting continuity across a gap.
      let other: Span | undefined = span
      while (other && other.data.every(item => item.dead)) other = before ? other.prev : other.next
      if (other) return { data, cursor: row.seq, error: 'History is incomplete while offline.' }
    }
    index = before ? (span?.data.length ?? 0) - 1 : 0
  }
  return { data }
}

export class Timeline {
  private readonly histories = new WeakMap<HistorySource, Map<string, History>>()

  private readonly store: MessageStore
  private readonly active: (upstream: HistorySource) => boolean
  private readonly waitForSend?: (channel: MessageScope) => Promise<void> | undefined

  constructor(store: MessageStore, active: (upstream: HistorySource) => boolean,
    waitForSend?: (channel: MessageScope) => Promise<void> | undefined) {
    this.store = store
    this.active = active
    this.waitForSend = waitForSend
  }

  private history(upstream: HistorySource, id: string) {
    let channels = this.histories.get(upstream)
    if (!channels) this.histories.set(upstream, channels = new Map())
    let history = channels.get(id)
    if (!history) channels.set(id, history = { latest: {}, before: new Map(), after: new Map() })
    return history
  }

  private run<T>(history: History, job: () => Promise<T>) {
    // A second request uses the gap state committed by the first; other channels stay independent.
    const task = history.pending ? history.pending.then(job) : job()
    const clear = () => { if (history.pending === pending) history.pending = undefined }
    const pending = task.then(clear, clear)
    history.pending = pending
    return task
  }


  async list(channel: MessageScope, upstream: HistorySource | undefined, params: Query): Promise<MessagePage> {
    const query = options(params)
    const spans = await this.store.spans(channel)
    const serve = async (source?: HistorySource, history?: History): Promise<MessagePage> => {
      const { direction, anchor, limit, order } = query
      let error: string | undefined
      let data: StoredMessage[]
      let next: string | undefined
      let prev: string | undefined
      if (direction === 'around') {
        const initial = spans.messageAt(anchor!)
        const remaining = limit - Number(!!initial && !initial.dead)
        const backward = budget(2)
        let previous = await this.fill(channel, source, spans, history, 'before', anchor, Math.floor(remaining / 2), backward)
        const following = await this.fill(channel, source, spans, history, 'after', anchor, remaining - previous.data.length, budget(2))
        if (!following.cursor && previous.cursor && !previous.error && previous.data.length + following.data.length < remaining) {
          previous = await this.fill(channel, source, spans, history, 'before', anchor, remaining - following.data.length, backward)
        }
        data = previous.data.reverse()
        const center = spans.messageAt(anchor!)
        if (center && !center.dead) data.push(center)
        data.push(...following.data)
        prev = previous.cursor
        next = following.cursor
        error = previous.error ?? following.error
      } else {
        const steps = budget(pageBudget)
        if (source && history && anchor === undefined && (!history.primed || params.next === latestToken)) {
          if (history.primed) {
            history.latest = {}
            history.primed = false
          }
          error = await this.prime(channel, source, spans, history, steps)
        }
        const result = error ? scan(spans, direction, anchor, limit) : await this.fill(channel, source, spans, history, direction, anchor, limit, steps)
        data = result.data
        if (direction === 'before') data.reverse()
        next = prev = error ? latestToken : result.cursor
        if ('error' in result) error ??= result.error
      }
      if (order === 'desc') data.reverse()
      return { data, next, prev, ...(error && { error }) }
    }
    if (!upstream?.getMessageList || !this.active(upstream)) return serve()
    const history = this.history(upstream, channel.channelId)
    return this.run(history, () => this.active(upstream) ? serve(upstream, history) : serve())
  }

  private async prime(channel: MessageScope, upstream: HistorySource, spans: SpanList, history: History, steps: Budget) {
    while (!history.primed && steps.remaining > 0 && this.active(upstream)) {
      const error = await this.fetch(channel, upstream, spans, history, 'before', steps)
      if (error) return error
    }
    if (!history.primed && this.active(upstream)) return stalled
  }

  private async fill(channel: MessageScope, upstream: HistorySource | undefined, spans: SpanList, history: History | undefined,
    side: Side, anchor: bigint | undefined, limit: number, steps: Budget) {
    let error: string | undefined
    let result: Window
    for (;;) {
      const active = upstream && this.active(upstream)
      result = scan(spans, side, anchor, limit, active ? history : undefined, !active)
      if (!result.boundary || result.data.length >= limit || !upstream || !history || !steps.remaining) break
      error = await this.fetch(channel, upstream, spans, history, side, steps, result.boundary)
      if (error) {
        // Render cached rows even across this gap, but keep the retry cursor on its near side.
        const retry = scan(spans, side, anchor, limit, history)
        const cached = scan(spans, side, anchor, limit)
        return { data: cached.data, cursor: retry.cursor ?? result.cursor, error }
      }
    }
    return { data: result.data, cursor: result.cursor, error: result.error ?? error }
  }

  private async fetch(channel: MessageScope, upstream: HistorySource, spans: SpanList, history: History, side: Side, steps: Budget, boundary?: Boundary) {
    const gap = boundary?.gap ?? history.latest
    const anchorCursor = boundary && gap.cursor === undefined && !gap.replay && upstream.features.includes('message.list.from')
      ? boundary.row.id : undefined
    const replay = !!boundary && (!!gap.replay || (!anchorCursor && gap.cursor === undefined))
    const direction = replay ? 'before' : side
    const cursor = gap.cursor ?? anchorCursor
    const other = side === 'before' ? boundary?.span.prev?.back : boundary?.span.next?.front
    const key = JSON.stringify([direction, cursor])
    if (steps.seen.has(key)) return stalled
    steps.seen.add(key)
    steps.remaining--
    const finish = spans.beginSync(boundary?.span ?? spans.tail)
    try {
      let page: BidiList<Message>
      try {
        page = await upstream.getMessageList(channel.channelId, cursor, direction, upstreamLimit, 'asc')
      } catch (error) {
        if (!this.active(upstream)) return
        if (!unsupported(error)) return unavailable
        gap.done = true
        if (!boundary) history.primed = true
        return
      }
      if (!this.active(upstream)) return
      const pending = this.waitForSend?.(channel)
      if (pending) {
        await pending
        if (!this.active(upstream)) return
      }
      return await this.accept(channel, spans, history, gap, page, { side, cursor, replay, adjacent: !!anchorCursor || !!gap.adjacent, other }, boundary)
    } finally {
      finish()
    }
  }

  private async accept(channel: MessageScope, spans: SpanList, history: History, gap: Gap,
    page: BidiList<Message>, { side, cursor, replay, adjacent, other }: FetchAttempt, boundary?: Boundary) {
    const rows = page.data.map(message => incoming(message))
    const before = replay || side === 'before'
    const from = before ? rows.at(-1) : rows[0]
    const to = before ? rows[0] : rows.at(-1)
    const first = to ?? (before ? rows.find(Boolean) : rows.findLast(Boolean))
    const anchor = boundary?.row
    let stitch: StoredMessage | undefined
    if (anchor && from && adjacent && !replay
      && !rows.some(row => row?.id === anchor.id)) {
      const neighbor = await this.store.getMessage(channel, from.id)
      if (before ? (neighbor ? BigInt(neighbor.seq) < BigInt(anchor.seq) : from.createdAt <= anchor.createdAt)
        : (neighbor ? BigInt(neighbor.seq) > BigInt(anchor.seq) : from.createdAt >= anchor.createdAt)) stitch = anchor
    }
    if (stitch) {
      if (before) rows.push(stitch)
      else rows.unshift(stitch)
    }
    const segments: IncomingMessage[][] = []
    let segment: IncomingMessage[] | undefined
    for (const row of rows) {
      if (!row) { segment = undefined; continue }
      if (!segment) segments.push(segment = [])
      segment.push(row)
    }
    for (const segment of segments) {
      if (segment.length === 1 && segment[0] === stitch) continue
      await this.store.ingestHistory(channel, segment, stitch?.id)
    }

    const token = before ? page.next || page.prev : page.prev || page.next
    const repeated = !!token && token === cursor
    const near = anchor && spans.seek(BigInt(anchor.seq), side)
    const connected = near && other !== undefined && near.front <= other && near.back >= other
    let target = gap
    let onFrontier = false
    if (first && (!replay || side === 'before')) {
      const row = (await this.store.getMessage(channel, first.id))!
      const span = spans.seek(BigInt(row.seq), side)!
      if (!anchor || span === near) {
        const frontier = edge(span, side)
        target = gapOf(history, side, frontier.id)
        onFrontier = first === to && row.id === frontier.id
        if (anchor && target !== gap) history[side].delete(anchor.id)
      }
    }
    if (!boundary && (first || (!token && !rows.length))) history.primed = true
    if (before && cursor === undefined && token && from) {
      const newest = await this.store.getMessage(channel, from.id)
      if (newest && spans.tail?.back === BigInt(newest.seq)) gapOf(history, 'after', newest.id).done = true
    }

    // Only an empty page from a known continuation proves exhaustion. A nonempty
    // cursorless slice may be an adapter's partial cache, not the end of the gap.
    if (!token) {
      if (rows.length) return connected || target.done ? undefined : stalled
      if (replay) {
        gap.cursor = undefined
        return stalled
      }
      gap.done = true
      return
    }
    if (repeated) return stalled
    if (target === gap || target.cursor === undefined) {
      target.cursor = token
      target.replay = replay && !onFrontier
      target.adjacent = !target.replay && onFrontier
      target.done = false
    }
  }
}

interface Budget {
  remaining: number
  seen: Set<string>
}

function budget(remaining: number): Budget {
  return { remaining, seen: new Set() }
}

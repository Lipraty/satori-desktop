import { isDeepStrictEqual } from 'node:util'
import { SapError, SyncFlag, type Message as Source } from '@satoriapp/protocol'
import { observe, type Message } from './index.ts'
import { allocate } from './sequence.ts'

export type Side = 'before' | 'after'

// Only a proven adjacency removes endpoint bits. Sequence proximity is not evidence.
function join(left: Message, right: Message) {
  if (left.seq >= right.seq) throw new SapError('invalid_cursor')
  left.syncFlag &= SyncFlag.OLDEST
  right.syncFlag &= SyncFlag.NEWEST
}

export class Span {
  readonly platform: string
  readonly channelId: string
  data: Message[]
  type: 'local' | 'sync' | 'remote' = 'local'
  prev?: Span
  next?: Span
  start = false
  end = false
  live?: bigint
  current = false

  constructor(platform: string, channelId: string, data: Message[]) {
    this.platform = platform
    this.channelId = channelId
    this.data = data
  }

  get front() { return this.data[0].seq }
  get back() { return this.data[this.data.length - 1].seq }

  find(seq: bigint): Span | undefined {
    let span: Span | undefined = this
    while (span && span.front > seq) span = span.prev
    return span && span.back >= seq ? span : undefined
  }

  message(seq: bigint) {
    const span = this.find(seq)
    if (!span) return
    if (span.back === seq) return span.edge('after')
    return span.data.find(item => item.seq === seq)
  }

  edge(side: Side) {
    return this.data[side === 'before' ? 0 : this.data.length - 1]
  }

  append(item: Message) {
    join(this.edge('after'), item)
    this.data.push(item)
  }

  prepend(item: Message) {
    join(item, this.data[0])
    this.data.unshift(item)
  }

  // Work on the observation, never mutate committed messages before the write succeeds.
  static observe(platform: string, channelId: string, values: Source[], known: Map<string, Message>,
    occupied: ReadonlySet<bigint>, event?: { type?: string; timestamp?: number }) {
    const pivot = Math.max(0, values.findIndex(item => known.has(item.id!)))
    function at(index: number, left?: bigint, right?: bigint) {
      const value = values[index]
      const old = known.get(value.id!)
      const time = value.createdAt ?? value.timestamp ?? event?.timestamp
      const seq = old?.seq ?? allocate(time!, left, right, occupied)
      return observe(channelId, value, seq, old, event)
    }
    const span = new Span(platform, channelId, [at(pivot)])
    for (let i = pivot - 1; i >= 0; --i) span.prepend(at(i, undefined, span.front))
    for (let i = pivot + 1; i < values.length; ++i) span.append(at(i, span.back))
    return span
  }

  static split(left: Pick<Message, 'syncFlag'>, right: Pick<Message, 'syncFlag'>) {
    left.syncFlag |= SyncFlag.NEWEST
    right.syncFlag |= SyncFlag.OLDEST
  }

  // A conflicting page no longer proves any of its inner edges. A later
  // overlapping observation can establish them again using append/prepend.
  isolate() {
    for (const item of this.data) item.syncFlag = SyncFlag.ISOLATED
  }

  *changes(known: ReadonlyMap<string, Message>) {
    for (const item of this.data) {
      const old = known.get(item.id)
      if (!old || !isDeepStrictEqual(item, old)) yield item
    }
  }

  private connect(channels: Map<string, Span>, left?: Span, right?: Span) {
    this.prev = left
    this.next = right
    if (left) left.next = this
    if (right) right.prev = this
    else channels.set(this.channelId, this)
  }

  // During a write, readers wait on the channel queue. Only a new tail can
  // be attached without displacing committed data that rollback must retain.
  stage(channels: Map<string, Span>) {
    const head = channels.get(this.channelId)
    if (!head || this.front > head.back) this.connect(channels, head)
  }

  detach(channels: Map<string, Span>) {
    if (channels.get(this.channelId) !== this) return
    if (this.prev) {
      this.prev.next = undefined
      channels.set(this.channelId, this.prev)
      this.prev = undefined
    } else channels.delete(this.channelId)
  }

  // Splice the visible run only at publication. Keep untouched prefixes and
  // suffixes; page boundaries inside a longer interval are not new gaps.
  publish(channels: Map<string, Span>) {
    this.type = 'remote'
    const head = channels.get(this.channelId)
    let left = head
    let right: Span | undefined
    while (left && left.front > this.back) {
      right = left
      left = left.prev
    }
    const high = left
    let low: Span | undefined
    while (left && left.back >= this.front) {
      low = left
      left = left.prev
    }
    if (!right && head) {
      this.live = head.live
      this.current = head.current
    }
    if (low && high) {
      this.start = low.start && this.front >= low.front
      this.end = high.end
      if (this.back < high.back) {
        const rest = high.data.slice(high.data.findIndex(item => item.seq > this.back))
        if (this.edge('after').syncFlag & SyncFlag.NEWEST) {
          Span.split(this.edge('after'), rest[0])
          const suffix = new Span(this.platform, this.channelId, rest)
          suffix.type = 'remote'
          suffix.end = this.end
          suffix.live = this.live
          suffix.current = this.current
          this.current = false
          this.end = false
          this.live = undefined
          suffix.connect(channels, this, right)
          right = suffix
        } else {
          this.data = this.data.concat(rest)
        }
      }
      if (low.front < this.front) {
        low.data.length = low.data.findLastIndex(item => item.seq < this.front) + 1
        if (this.data[0].syncFlag & SyncFlag.OLDEST) {
          Span.split(low.edge('after'), this.data[0])
          low.end = this.start = false
          low.live = undefined
          low.current = false
          left = low
        } else {
          // A live append extends the existing array instead of copying the full channel.
          for (const item of this.data) low.data.push(item)
          low.end = this.end
          low.live = this.live
          low.current = this.current
          low.connect(channels, left, right)
          return low
        }
      }
    } else if (left) this.end = left.end
    this.connect(channels, left, right)
    return this
  }

  static restore(channels: Map<string, Span>, platform: string, rows: Message[]) {
    const channelId = rows[0].channelId
    let start = 0
    for (let i = 1; i < rows.length; i++) {
      if (rows[i - 1].syncFlag & SyncFlag.NEWEST || rows[i].syncFlag & SyncFlag.OLDEST) {
        new Span(platform, channelId, rows.slice(start, i)).publish(channels)
        start = i
      }
    }
    return new Span(platform, channelId, start ? rows.slice(start) : rows).publish(channels)
  }

  read(side: Side, pivot: bigint | undefined, limit: number) {
    const step = side === 'before' ? -1 : 1
    const offset = pivot == null ? -1 : this.data.findIndex(item => item.seq === pivot)
    if (pivot != null && offset < 0) throw new SapError('invalid_cursor')
    let index = offset >= 0 ? offset + step : step < 0 ? this.data.length - 1 : 0
    const data: Message[] = []
    while (this.data[index] && data.length < limit) {
      const message = this.data[index]
      if (!message.dead) data.push(message)
      index += step
    }
    const next = this.data[index] ? data.at(-1)?.seq ?? pivot : undefined
    return { data: step < 0 ? data.reverse() : data, next }
  }
}

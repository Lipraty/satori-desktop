import { SyncFlag } from '@satoriapp/protocol'
import type { StoredMessage } from './store.ts'

export interface Span {
  type: 'remote' | 'local' | 'sync'
  front: bigint
  back: bigint
  data: StoredMessage[]
  prev?: Span
  next?: Span
}

export type Side = 'before' | 'after'

export function lowerBound(rows: StoredMessage[], seq: bigint, inclusive = true) {
  let start = 0
  let end = rows.length
  while (start < end) {
    const mid = (start + end) >>> 1
    const value = BigInt(rows[mid].seq)
    if (value < seq || (!inclusive && value === seq)) start = mid + 1
    else end = mid
  }
  return start
}

export class SpanList {
  head?: Span
  tail?: Span
  private readonly syncing = new WeakMap<Span, { type: 'remote' | 'local', count: number }>()

  constructor(rows: StoredMessage[]) {
    this.replace(rows, 'remote')
  }

  seek(seq: bigint, side: Side) {
    if (side === 'before') {
      let span = this.tail
      while (span && span.front > seq) span = span.prev
      return span
    }
    let span = this.head
    while (span && span.back < seq) span = span.next
    return span
  }

  messageAt(seq: bigint) {
    const span = this.seek(seq, 'before')
    const row = span?.data[lowerBound(span.data, seq)]
    return row?.seq === String(seq) ? row : undefined
  }

  beginSync(span?: Span) {
    if (!span) return () => {}
    let sync = this.syncing.get(span)
    if (!sync) {
      sync = { type: span.type as 'remote' | 'local', count: 0 }
      this.syncing.set(span, sync)
      span.type = 'sync'
    }
    sync.count++
    return () => {
      if (--sync.count) return
      span.type = sync.type
      this.syncing.delete(span)
    }
  }

  replace(rows: StoredMessage[], type: 'remote' | 'local' = 'local') {
    if (!rows.length) return
    const front = BigInt(rows[0].seq)
    const back = BigInt(rows.at(-1)!.seq)
    const first = this.seek(front, 'after')
    if (rows.length === 1 && first && first.front <= front) {
      const index = lowerBound(first.data, front)
      if (first.data[index]?.seq === rows[0].seq && first.data[index].syncFlag === rows[0].syncFlag) {
        first.data[index] = rows[0]
        const sync = this.syncing.get(first)
        if (sync) sync.type = 'local'
        else first.type = 'local'
        return
      }
    }
    const before = first ? first.prev : this.tail
    let after = first
    let data = rows
    if (after && after.front <= back) {
      data = []
      let index = 0
      do {
        for (const row of after.data) {
          const seq = BigInt(row.seq)
          while (index < rows.length && BigInt(rows[index].seq) < seq) data.push(rows[index++])
          data.push(rows[index]?.seq === row.seq ? rows[index++] : row)
        }
        after = after.next
      } while (after && after.front <= back)
      while (index < rows.length) data.push(rows[index++])
    }

    let prev = before
    let start = 0
    for (let end = 1; end <= data.length; end++) {
      const last = data[end - 1]
      if (end < data.length && !(last.syncFlag & SyncFlag.NEWEST) && !(data[end].syncFlag & SyncFlag.OLDEST)) continue
      const span: Span = {
        type, front: BigInt(data[start].seq), back: BigInt(last.seq), prev,
        data: start === 0 && end === data.length ? data : data.slice(start, end),
      }
      if (prev) prev.next = span
      else this.head = span
      prev = span
      start = end
    }
    prev!.next = after
    if (after) after.prev = prev
    else this.tail = prev
  }
}

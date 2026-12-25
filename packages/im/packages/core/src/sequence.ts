import type { Value } from './span.ts'

// 10 reserved bits + 42 milliseconds bits + 12 slot bits.
export function seqBlock(timestamp: number) {
  if (timestamp < 0 || timestamp >= 2 ** 42) throw new RangeError('Timestamp exceeds 42 bits')
  const start = BigInt(timestamp) << 12n
  return { start, end: start + 4095n }
}

export function parseSeq(seq: bigint) {
  return { timestamp: Number(seq >> 12n), sequence: Number(seq & 4095n) }
}

// 左右邻居由调用方按完整时间线确定。将开区间限制在目标毫秒内。
export function allocateSeq(timestamp: number, left?: bigint, right?: bigint): bigint | undefined {
  const { start, end } = seqBlock(timestamp)
  if (left === undefined && right === undefined) return start + 2048n

  const first = left === undefined || left < start ? start : left + 1n
  const last = right === undefined || right > end ? end : right - 1n
  if (first > last) return
  return left === undefined ? last : first
}

// Append and, only if necessary, move the consecutive suffix ending at 4095.
export function appendSeq(timestamp: number, time: readonly Point[], from: number, to: number) {
  const next = allocateSeq(timestamp, from < to ? time[to - 1].value.seq : undefined)
  if (next !== undefined) return { from: to, seqs: [next] }

  const { start, end } = seqBlock(timestamp)
  let at = to, right = end
  while (at > from && time[at - 1].value.seq === right) {
    at--
    right--
  }
  if (right < start) throw new RangeError('More than 4096 positions in one millisecond')
  const left = at > from ? time[at - 1].value.seq! + 1n : start
  let seq = (left + right) / 2n
  return { from: at, seqs: Array.from({ length: to - at + 1 }, () => seq++) }
}

// 同一毫秒的全部消息按目标顺序传入，新增位置为 undefined。
export function resequence(timestamp: number, sequences: readonly (bigint | undefined)[]): bigint[] {
  const { start: base } = seqBlock(timestamp)
  const count = sequences.length
  if (count > 4096) throw new RangeError('More than 4096 positions in one millisecond')

  // 位置减去目标下标即前方空位数。最长非递减子序列给出最多可保留的旧坐标。
  const offsets = new Int16Array(count)
  const previous = new Int16Array(count)
  const tails: number[] = []
  for (let i = 0; i < count; i++) {
    const seq = sequences[i]
    if (seq === undefined) continue
    const offset = Number(seq - base) - i
    if (offset < 0 || offset > 4096 - count) continue

    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (offsets[tails[mid]] <= offset) lo = mid + 1
      else hi = mid
    }
    offsets[i] = offset
    previous[i] = lo ? tails[lo - 1] : -1
    tails[lo] = i
  }

  // 从最后一个保留点向后追加，其余空段紧贴右侧保留点向前填充。
  const result = new Array<bigint>(count)
  let anchor = tails.at(-1) ?? -1
  let offset = anchor < 0 ? Math.min(2048, 4096 - count) : offsets[anchor]
  for (let i = count - 1; i >= 0; i--) {
    if (i === anchor) {
      result[i] = sequences[i]!
      offset = offsets[i]
      anchor = previous[i]
    } else {
      result[i] = base + BigInt(i + offset)
    }
  }
  return result
}

type SyncFlag = NonNullable<Value['syncFlag']>
type Placement = { seq: bigint, syncFlag: SyncFlag }
type Point = { timestamp?: number, value: Pick<Value, 'seq' | 'syncFlag'> }
type Write<T> = (row: T, patch: Placement) => void

export function lowerBound(time: readonly { value: { seq?: bigint } }[], seq: bigint): number {
  let lo = 0
  let hi = time.length
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2)
    if (time[mid].value.seq! < seq) lo = mid + 1
    else hi = mid
  }
  return lo
}

// Only fragments sharing an identity constrain one another. Sort each such
// component once; a single fragment already supplies its own order.
function components<T>(parts: T[][]) {
  if (parts.length === 1) return parts
  const graph = new Map<T, { degree: number, edges: [item: T, forward: boolean][] }>()
  for (const part of parts) for (const [i, row] of part.entries()) {
    if (!graph.has(row)) graph.set(row, { degree: 0, edges: [] })
    if (!i) continue
    graph.get(part[i - 1])!.edges.push([row, true])
    graph.get(row)!.edges.push([part[i - 1], false])
    graph.get(row)!.degree++
  }
  const result: T[][] = []
  for (const root of graph.keys()) {
    const group = new Set([root]), order: T[] = []
    for (const row of group) {
      const { degree, edges } = graph.get(row)!
      if (!degree) order.push(row)
      for (const [item] of edges) group.add(item)
    }
    for (const row of order) {
      for (const [item, forward] of graph.get(row)!.edges) {
        if (forward && --graph.get(item)!.degree === 0) order.push(item)
      }
      graph.delete(row)
    }
    if (order.length !== group.size) throw new RangeError('Inconsistent fragment order')
    result.push(order)
  }
  return result
}

export function arrange<T extends Point>(time: T[], fragments: T[][], timestamp: number, write: Write<T>): void {
  const plans: { from: number, to: number, rows: T[], seqs: bigint[] }[] = []
  const millis = (row: T) => row.value.seq === undefined ? row.timestamp ?? timestamp : parseSeq(row.value.seq).timestamp
  const blocks = new Map<number, T[][]>()
  const edges = new Map<T, number>()
  for (const page of fragments) {
    if (!page.length) continue
    let first = page[0], last = page[0]
    for (const [stamp, part] of Map.groupBy(page, millis)) {
      let block = blocks.get(stamp)
      if (!block) blocks.set(stamp, block = [])
      block.push(part)
      if (stamp < millis(first)) first = part[0]
      if (stamp >= millis(last)) last = part.at(-1)!
    }
    // Difference of intervals: the prefix sum counts coverage of each seam.
    if (first !== last) {
      edges.set(first, (edges.get(first) ?? 0) + 1)
      edges.set(last, (edges.get(last) ?? 0) - 1)
    }
  }
  if (!blocks.size) return

  // Plan every block before changing live rows; a later block can overflow.
  for (const [stamp, parts] of [...blocks].sort(([a], [b]) => a - b)) {
    const { start, end } = seqBlock(stamp)
    if (parts.length === 1 && parts[0].length === 1) {
      const row = parts[0][0]
      if (row.value.seq !== undefined) {
        const at = lowerBound(time, row.value.seq)
        plans.push({ from: at, to: at + 1, rows: [row], seqs: [row.value.seq] })
      } else {
        const to = lowerBound(time, end + 1n)
        const plan = appendSeq(stamp, time, lowerBound(time, start), to)
        const rows = time.slice(plan.from, to)
        rows.push(row)
        plans.push({ ...plan, to, rows })
      }
      continue
    }

    // Refill only this component's anchor slots. The last slot also receives
    // its trailing new items. Groups without any anchors append in input order.
    const from = lowerBound(time, start), to = lowerBound(time, end + 1n)
    const anchors = new Map<T, { order: T[], index: number, remaining: number }>()
    const rows: T[] = [], tail: T[] = []
    for (const order of components(parts)) {
      const group = { order, index: 0, remaining: 0 }
      for (const row of order) if (row.value.seq !== undefined) {
        anchors.set(row, group)
        group.remaining++
      }
      if (!group.remaining) tail.push(...order)
    }
    for (let i = from; i < to; i++) {
      const group = anchors.get(time[i])
      if (!group) {
        rows.push(time[i])
        continue
      }
      group.remaining--
      while (group.index < group.order.length) {
        const row = group.order[group.index++]
        rows.push(row)
        if (group.remaining && row.value.seq !== undefined) break
      }
    }
    rows.push(...tail)
    plans.push({ from, to, rows, seqs: resequence(stamp, rows.map(row => row.value.seq)) })
  }

  const patches: [T, Placement][] = []
  let previous: T | undefined
  let seq = 0n
  let left = false
  let inside = 0
  const flag = (row: T) => row.value.seq === undefined ? 3 : row.value.syncFlag ?? 3
  const patch = (row: T, right: boolean) => {
    const syncFlag = (Number(!left) + 2 * Number(!right)) as SyncFlag
    if (row.value.seq !== seq || flag(row) !== syncFlag) patches.push([row, { seq, syncFlag }])
  }
  const visit = (at: number, row = time[at], pos = row.value.seq!) => {
    if (previous) {
      // Only displaced rows need a lookup in the unmodified timeline.
      const right = inside > 0 || !(flag(row) & 1)
        && time[(time[at] === row ? at : lowerBound(time, row.value.seq!)) - 1] === previous
      patch(previous, right)
      left = right
    } else {
      left = at > 0 && !(flag(row) & 1)
    }
    inside += edges.get(row) ?? 0
    previous = row
    seq = pos
  }

  let cursor = Math.max(0, plans[0].from - 1)
  let growth = 0
  for (const { from, to, rows, seqs } of plans) {
    growth += rows.length - (to - from)
    // Across an uncovered gap only its two boundary points can change neighbors.
    if (!inside && from - cursor > 2) {
      visit(cursor)
      patch(previous!, !(flag(previous!) & 2))
      previous = undefined
      cursor = from - 1
    }
    for (; cursor < from; cursor++) visit(cursor)
    for (let i = 0; i < rows.length; i++) visit(from + i, rows[i], seqs[i])
    cursor = to
  }
  const hasRight = cursor < time.length
  if (hasRight) visit(cursor)
  patch(previous!, hasRight && !(flag(previous!) & 2))

  // Each block only grows. Move each unchanged interval at most once.
  let end = time.length
  if (growth) time.length += growth
  for (let i = plans.length - 1; i >= 0; i--) {
    const { from, to, rows } = plans[i]
    if (growth && to < end) time.copyWithin(to + growth, to, end)
    growth -= rows.length - (to - from)
    for (let j = 0; j < rows.length; j++) {
      const at = from + growth + j
      if (time[at] !== rows[j]) time[at] = rows[j]
    }
    end = from
  }
  for (const [row, update] of patches) write(row, update)
}

export function remove<T extends Point>(time: T[], row: T, write: Write<T>): void {
  const at = lowerBound(time, row.value.seq!)
  time.splice(at, 1)
  // Only a one-sided endpoint passes its break to the connected neighbor.
  const mask = row.value.syncFlag
  if (mask !== 1 && mask !== 2) return
  const neighbor = time[mask === 1 ? at : at - 1]
  const { seq, syncFlag } = neighbor.value
  write(neighbor, { seq: seq!, syncFlag: (syncFlag! | mask) as SyncFlag })
}

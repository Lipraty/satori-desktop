import { SapError } from '@satoriapp/protocol'

const end = 1n << 54n

export function cursor(value: string) {
  if (!/^\d{1,17}$/.test(value)) throw new SapError('invalid_cursor')
  const seq = BigInt(value)
  if (seq >= end) throw new SapError('invalid_cursor')
  return seq
}

// An isolated message starts halfway through its millisecond. Grow towards
// the next known position without moving a previously assigned sequence.
export function allocate(time: number, left?: bigint, right?: bigint, occupied?: ReadonlySet<bigint>) {
  if (!Number.isSafeInteger(time) || time < 0 || time >= 2 ** 42) throw new SapError('invalid_cursor')
  const base = BigInt(time) << 12n
  const ceiling = base + 4096n
  let seq = base + 2048n
  if (left != null) seq = left < base ? base : left + 1n
  else if (right != null) seq = right >= ceiling ? ceiling - 1n : right - 1n
  const step = left == null && right != null ? -1n : 1n
  while (occupied?.has(seq)) seq += step
  if (seq < base || seq >= ceiling || (right != null && seq >= right)) throw new SapError('invalid_cursor')
  return seq
}

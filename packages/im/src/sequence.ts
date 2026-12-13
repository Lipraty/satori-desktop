export const MAX_SEQ = (1n << 54n) - 1n

export function encodeSeq(timestampMs: number, sequence: number): bigint {
  return (BigInt(timestampMs) << 12n) | BigInt(sequence & 0xfff)
}

export function decodeSeq(seq: bigint): { timestamp: number, sequence: number } {
  return { timestamp: Number(seq >> 12n), sequence: Number(seq & 0xfffn) }
}

export function allocateSeq(timestampMs: number, neighbor?: { side: 'left' | 'right', seq: bigint }): bigint {
  if (!neighbor) return encodeSeq(timestampMs, 2048)
  const timestamp = Number(neighbor.seq >> 12n)
  if (neighbor.side === 'left')
    return timestampMs > timestamp ? encodeSeq(timestampMs, 0) : neighbor.seq + 1n
  return timestampMs < timestamp ? encodeSeq(timestampMs, 4095) : neighbor.seq - 1n
}

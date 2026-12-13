import type { Universal } from '@satorijs/core'
import type { BridgeTransport } from '../bridge/transport.ts'
import type * as Wire from '../bridge/wire.ts'

export function conversationPath(id: string) {
  return `conversations/${encodeURIComponent(id)}`
}

export function fetchMessage(bridge: BridgeTransport, channelId: string, messageId: string) {
  return bridge.json<Wire.Message>('messages/get', { method: 'POST', data: { conversationId: channelId, messageId } })
}

function sequence(value?: string) {
  return value && /^\d+$/.test(value) ? BigInt(value) : undefined
}

function compareMessages(a: Wire.Message, b: Wire.Message) {
  if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp
  const left = sequence(a.msgSeq)
  const right = sequence(b.msgSeq)
  if (left === right) return 0
  if (left === undefined) return 1
  if (right === undefined) return -1
  return left < right ? -1 : 1
}

function cursorFor(message: Wire.Message, direction: 'before' | 'after') {
  const seq = sequence(message.msgSeq)
  if (direction === 'before' && seq !== undefined && seq <= 1n) return
  return `qqnt:${seq ?? ''}:${message.id}`
}

export async function listHistory(
  bridge: BridgeTransport, channelId: string, cursor: string | undefined,
  direction: Universal.Direction, limit: number, order: Universal.Order,
): Promise<Universal.BidiList<Wire.Message>> {
  const path = `${conversationPath(channelId)}/history`
  const read = async (params: Record<string, string | number>) => {
    const { messages } = await bridge.json<Wire.HistoryPage>(path, { params })
    return messages.sort(compareMessages)
  }
  limit = Math.min(200, Math.max(1, limit))
  const token = cursor?.match(/^qqnt:(\d*):(.+)$/)
  const id = token?.[2] ?? cursor
  const seq = sequence(token?.[1])
  const before = (limit: number) => {
    if (!id) return read({ latest: 1, limit })
    if (seq === undefined) return read({ beforeId: id, limit })
    // The bridge's sequence endpoint includes its upper bound.
    return seq > 1n ? read({ beforeSeq: String(seq - 1n), limit }) : []
  }
  if (direction === 'around' && id) {
    const olderLimit = Math.floor((limit - 1) / 2)
    const newerLimit = limit - 1 - olderLimit
    const [older, anchor, newer] = await Promise.all([
      olderLimit ? before(olderLimit) : [],
      fetchMessage(bridge, channelId, id),
      newerLimit ? read({ afterId: id, limit: newerLimit }) : [],
    ])
    const first = olderLimit ? older[0] : anchor
    const last = newerLimit ? newer.at(-1) : anchor
    const data = [...older, anchor, ...newer]
    if (order === 'desc') data.reverse()
    return { data, prev: first && cursorFor(first, 'before'), next: last && cursorFor(last, 'after') }
  }
  const forward = direction === 'after' && !!id
  const data = forward ? await read({ afterId: id, limit }) : await before(limit)
  // The bridge's cursor uses the raw page's last row, which can be the newest row.
  // A cursorless initial response can also be a partial cache slice, not the beginning.
  const edge = forward ? data.at(-1) : data[0]
  const next = edge && cursorFor(edge, forward ? 'after' : 'before')
  if (order === 'desc') data.reverse()
  return { data, prev: next, next }
}

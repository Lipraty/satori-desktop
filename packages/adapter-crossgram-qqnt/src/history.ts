import { HttpError } from '@cordisjs/http'
import type { Universal } from '@satorijs/core'
import type { QQNTBot } from './bot.ts'
import type { HistoryQuery, Message } from './types.ts'
import { decodeMessage } from './utils.ts'

function sequence(value?: string) {
  if (value && /^\d+$/.test(value)) return BigInt(value) || undefined
}

function cursor(message: Message) {
  return `qqnt:${sequence(message.msgSeq) ?? ''}:${message.id}`
}

export async function history(bot: QQNTBot, conversationId: string, token: string | undefined,
  direction: Universal.Direction, limit: number, order: Universal.Order): Promise<Universal.BidiList<Universal.Message>> {
  if (!Number.isFinite(limit)) throw new RangeError('Invalid QQNT history limit.')
  limit = Math.min(200, Math.max(1, Math.floor(limit)))
  const match = token?.match(/^qqnt:(\d*):(.*)$/)
  const messageId = match ? match[2] : token
  let seq = sequence(match?.[1])
  if (direction !== 'before' && !messageId) throw new Error('QQNT history requires an anchor.')
  const anchor = () => bot.internal.getMessage({ conversationId, messageId: messageId! })

  async function page(side: 'before' | 'after', size: number) {
    if (!size) return { data: [], next: `qqnt:${seq ?? ''}:${messageId}` }
    if (messageId || !token) {
      const params: HistoryQuery = messageId ? { [`${side}Id`]: messageId } : { latest: 1 }
      // Recalled and blank records count toward the bridge limit but can yield no visible rows.
      for (const count of size < 200 ? [size, 200] : [size]) {
        const { messages, nextCursor } = await bot.internal.getHistory(conversationId, { ...params, limit: count })
        const seen = new Set([messageId])
        const data: Message[] = []
        for (const message of messages) {
          if (seen.has(message.id)) continue
          seen.add(message.id)
          data.push(message)
          if (data.length === size) break
        }
        // Use the native traversal edge, not the display order. A short page may still have a successor.
        if (data.length) {
          const next = cursor(data.at(-1)!)
          if (side === 'before') data.reverse()
          return { data, next }
        }
        if (nextCursor && nextCursor !== messageId) return { data, next: nextCursor }
      }
      if (side === 'after' || !messageId) return { data: [] }
      if (!seq && !match) {
        try {
          seq = sequence((await anchor()).msgSeq)
        } catch (error) {
          if (!HttpError.is(error) || error.response?.status !== 404) throw error
        }
      }
    }
    if (!seq || seq <= 1n) return { data: [] }
    // beforeSeq is inclusive. The raw interval advances even through an entirely recalled page.
    const upper = seq - 1n
    const { messages, sequenceRange } = await bot.internal.getHistory(conversationId, { beforeSeq: String(upper), limit: size })
    const min = sequence(sequenceRange?.min)
    if (min && min > upper) throw new Error('QQNT history range did not advance.')
    const data = messages.filter(item => item.id !== messageId && (sequence(item.msgSeq) ?? upper) <= upper)
    const edge = min ? data.find(item => sequence(item.msgSeq) === min) : data.at(-1)
    const next = edge ? cursor(edge) : min && min > 1n ? `qqnt:${min}:` : undefined
    return { data, next }
  }

  let result: Universal.BidiList<Message>
  if (direction === 'around') {
    const center = await anchor()
    seq = sequence(center.msgSeq)
    const left = Math.floor((limit - 1) / 2)
    const before = await page('before', left)
    const after = await page('after', limit - left - 1)
    result = { data: [...before.data, center, ...after.data], prev: before.next, next: after.next }
  } else {
    const { data, next } = await page(direction, limit)
    result = { data, next, prev: next }
  }
  // Preserve native order for ties unless every record at that time has a sequence.
  const incomplete = new Set(result.data.filter(item => !sequence(item.msgSeq)).map(item => item.timestamp))
  result.data.sort((a, b) => a.timestamp - b.timestamp || (incomplete.has(a.timestamp) ? 0 : Number(BigInt(a.msgSeq!) - BigInt(b.msgSeq!))))
  if (order === 'desc') result.data.reverse()
  return { ...result, data: result.data.map(item => decodeMessage(bot, item)) }
}

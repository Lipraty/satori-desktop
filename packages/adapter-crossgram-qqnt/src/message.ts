import { type Bot, type Element, MessageEncoder, type Universal } from '@satorijs/core'
import { ReadableStream as NodeStream } from 'node:stream/web'
import type { QQNTBot } from './bot.ts'
import type * as QQNT from './types.ts'
import { decodeMessage, messageSession } from './utils.ts'

const kinds = { img: 'image', image: 'image', audio: 'voice', video: 'video', file: 'file' } as const
type Upload = { type: 'upload'; kind: QQNT.SendMedia['kind']; attrs: Element['attrs'] }

async function* frames(streams: ReadableStream<Uint8Array>[]) {
  for (const stream of streams) {
    for await (const bytes of stream) {
      for (let offset = 0; offset < bytes.length; offset += 1 << 20) {
        const chunk = bytes.subarray(offset, offset + (1 << 20))
        const length = Buffer.allocUnsafe(4)
        length.writeUInt32BE(chunk.length)
        yield length
        yield chunk
      }
    }
    yield Buffer.alloc(4)
  }
}

export class QQNTMessageEncoder extends MessageEncoder<QQNTBot> {
  private parts: (QQNT.TextPart | Upload)[] = []
  private replyToId?: string

  constructor(bot: Bot, channelId: string, referrer?: unknown, options?: Universal.SendOptions) {
    super(bot as QQNTBot, channelId, referrer, options)
  }

  private text(value: string) {
    if (!value) return
    const last = this.parts.at(-1)
    if (last?.type === 'text') last.text += value
    else this.parts.push({ type: 'text', text: value })
  }

  private newline() {
    const last = this.parts.at(-1)
    if (last && (last.type !== 'text' || !last.text.endsWith('\n'))) this.text('\n')
  }

  private forward(element: Element) {
    const { type, attrs, children } = element
    if (attrs.parentMessageId) {
      throw new Error('QQNT nested forwards cannot be forwarded as conversation messages.')
    }
    if (attrs.id) {
      return { from: String(attrs.channelId || this.channelId), messageIds: [String(attrs.id)], merged: false }
    }
    if (type !== 'message') throw new Error('QQNT forwards require an existing message ID.')
    const items = children.filter(child => child.type !== 'text' || child.attrs.content.trim())
    if (!items.length || items.some(child => !['message', 'qqnt:forward'].includes(child.type)
      || !child.attrs.id || child.attrs.parentMessageId)) {
      throw new Error('QQNT merged forwards require existing conversation message IDs.')
    }
    const from = String(attrs.channelId || items.find(child => child.attrs.channelId)?.attrs.channelId || this.channelId)
    if (items.some(child => child.attrs.channelId && String(child.attrs.channelId) !== from)) {
      throw new Error('QQNT merged forwards must come from the same conversation.')
    }
    return { from, messageIds: items.map(child => String(child.attrs.id)), merged: true }
  }

  private checkForwards(elements: Element[]) {
    for (const element of elements) {
      if (element.type === 'qqnt:forward' || element.type === 'message' && element.attrs.forward) {
        this.forward(element)
      } else if (element.children.length && (element.type !== 'message' || !element.attrs.id)) {
        this.checkForwards(element.children)
      }
    }
  }

  async render(elements: Element[], flush?: boolean) {
    // Validate the transformed tree before a sibling can flush a partial send.
    const root = elements === this.session.elements
    if (root) this.checkForwards(elements)
    await super.render(elements, flush)
    if (root && this.replyToId && !this.parts.length) throw new Error('QQ replies require message content.')
  }

  private receipt(data: QQNT.Message) {
    const message = decodeMessage(this.bot, data)
    const session = messageSession(this.bot, 'send', message, data)
    session.app.emit(session, 'send', session)
    this.results.push(message)
  }

  private async sendForward(element: Element) {
    const { from, messageIds, merged } = this.forward(element)
    await this.flush()
    if (this.replyToId) throw new Error('QQNT forwarded messages cannot be sent as replies.')
    const { messages } = await this.bot.internal.forwardMessages({ from, to: this.channelId, messageIds, merged })
    for (const message of messages) this.receipt(message)
  }

  async visit(element: Element) {
    const { type, attrs, children } = element
    switch (type) {
      case 'text': return this.text(attrs.content)
      case 'br': return this.text('\n')
      case 'p':
        this.newline()
        await this.render(children)
        return this.newline()
      case 'a': {
        const label = children.map(child => child.toString(true)).join('')
        await this.render(children)
        if (attrs.href && label !== attrs.href) this.text((label ? ' ' : '') + attrs.href)
        return
      }
      case 'sharp':
        if (attrs.id || attrs.name) this.text(`#${attrs.name || attrs.id}`)
        return
      case 'at': {
        const all = attrs.type === 'all'
        if (!all && !attrs.id) throw new Error('QQ mentions must target a user or everyone.')
        const text = `@${all ? '全体成员' : attrs.name || attrs.id}`
        const range = { offset: 0, length: text.length }
        this.parts.push({
          type: 'text',
          text,
          entities: [all
            ? { ...range, type: 'mention-all' }
            : { ...range, type: 'mention', userId: String(attrs.id) }],
        })
        return
      }
      case 'qqnt:face':
      case 'emoji': {
        if (!/^\d+$/.test(attrs.id)) throw new Error('QQ faces require a numeric ID.')
        const text = attrs.name || element.toString(true) || `[QQ表情 ${attrs.id}]`
        this.parts.push({
          type: 'text',
          text,
          entities: [{
            type: 'qq-face', offset: 0, length: text.length, faceId: String(attrs.id), faceType: Number(attrs.faceType ?? 1),
          }],
        })
        return
      }
      case 'qqnt:poke': {
        if (!attrs.id) throw new Error('QQ pokes require a user ID.')
        const count = attrs.count == null ? undefined : Number(attrs.count)
        if (count !== undefined && (!Number.isInteger(count) || count < 1)) throw new Error('Invalid QQ poke count.')
        await this.flush()
        if (this.replyToId) throw new Error('QQ pokes cannot be sent as replies.')
        const { message } = await this.bot.internal.sendPoke(this.channelId, { userId: String(attrs.id), count })
        if (message) this.receipt(message)
        return
      }
      case 'quote':
        await this.flush()
        if (this.replyToId) throw new Error('QQ messages cannot have multiple replies.')
        if (!attrs.id) throw new Error('QQ replies require a message ID.')
        this.replyToId = String(attrs.id)
        return
      case 'qqnt:forward':
        return this.sendForward(element)
      case 'message':
        if (attrs.forward || attrs.id) return this.sendForward(element)
        await this.flush()
        return this.render(children, true)
      case 'image': case 'img': case 'audio': case 'video': case 'file': {
        const src = attrs.src || attrs.url
        if (!src) return this.render(children)
        const kind = kinds[type]
        if (kind === 'image') {
          const sticker = this.bot.assets.sticker(src)
          if (sticker) {
            await this.flush()
            const data = await this.bot.internal.send({
              conversationId: this.channelId,
              replyToId: this.replyToId,
              sticker,
            })
            this.replyToId = undefined
            this.receipt(data)
            return
          }
          if (src.startsWith(`internal:${this.bot.platform}/`) && src.includes('/asset/stickers/')) {
            throw new Error('Could not resolve QQNT sticker reference.')
          }
        }
        const groupFile = kind === 'file' && /^\d+$/.test(this.channelId)
        const standalone = groupFile || kind === 'voice'
        if (standalone) await this.flush()
        if (groupFile && this.replyToId) throw new Error('QQ group files cannot be sent as replies.')
        this.parts.push({ type: 'upload', kind, attrs })
        if (standalone) await this.flush()
        return
      }
      default: await this.render(children)
    }
  }

  async flush() {
    if (!this.parts.length) return
    const controller = new AbortController()
    const signal = AbortSignal.any([this.bot.signal, controller.signal])
    const streams: ReadableStream<Uint8Array>[] = []
    const parts: QQNT.SendPart[] = []
    try {
      for (const item of this.parts) {
        if (item.type === 'text') {
          parts.push(item)
          continue
        }
        const { kind, attrs } = item
        const url = new URL((attrs.src || attrs.url).replace(/^internal:/, 'satori:').replace(/^base64:\/\//, 'data:application/octet-stream;base64,'))
        const response = await this.bot.ctx.std.http(url, { signal })
        if (!response.ok || !response.body) {
          await response.body?.cancel()
          throw new Error(`Could not load QQNT attachment (${response.status}).`)
        }
        streams.push(response.body)
        const length = response.headers.get('content-length')
        const filename = url.protocol.startsWith('http') && decodeURIComponent(url.pathname.split('/').at(-1)!)
        parts.push({
          type: 'media',
          media: {
            kind,
            name: attrs.title || filename || kind,
            mimeType: response.headers.get('content-type')?.split(';')[0],
            size: length && !response.headers.has('content-encoding') ? Number(length) : undefined,
            width: attrs.width == null ? undefined : Number(attrs.width),
            height: attrs.height == null ? undefined : Number(attrs.height),
            duration: attrs.duration == null ? undefined : Number(attrs.duration),
          },
        })
      }
      const manifest: QQNT.SendManifest = { conversationId: this.channelId, replyToId: this.replyToId }
      // Standalone media uses the bridge's voice/file upload path.
      if (parts.length === 1 && parts[0].type === 'media') manifest.media = [parts[0].media]
      else manifest.parts = parts
      if (streams.length > 1) manifest.mediaFraming = 'length-prefixed-v1'
      const body = manifest.mediaFraming ? NodeStream.from(frames(streams)) : streams[0]
      const data = await this.bot.internal.send(manifest, body, signal)
      this.receipt(data)
      this.parts = []
      this.replyToId = undefined
    } finally {
      controller.abort()
    }
  }
}

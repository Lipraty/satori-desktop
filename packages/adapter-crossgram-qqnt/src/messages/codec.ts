import { Buffer } from 'node:buffer'
import { at, audio, Element, file, image, MessageEncoder, quote, text, video, type Bot, type Universal } from '@satorijs/core'
import type * as Wire from '../bridge/wire.ts'
import type { CrossgramQqntBot } from '../index.ts'

const textChannel: Universal.Channel.Type = 0
const directChannel: Universal.Channel.Type = 1

export function decodeChannel(conversation: Wire.Conversation): Universal.Channel {
  return {
    id: conversation.id,
    type: conversation.kind === 'group' ? textChannel : directChannel,
    name: conversation.title,
  }
}

export function decodeGuild(bot: CrossgramQqntBot, conversation: Wire.Conversation): Universal.Guild {
  return {
    id: conversation.id,
    name: conversation.title,
    avatar: conversation.avatarUrl ?? (conversation.avatar && bot.assetUrl('files', conversation.avatar.locator)),
  }
}

export function decodeUser(bot: CrossgramQqntBot, user: Wire.User): Universal.User {
  return {
    id: user.id,
    name: user.name,
    avatar: user.avatar && bot.assetUrl('files', user.avatar.locator),
    isBot: user.id === bot.selfId || user.bot,
  }
}

function appendText(elements: Element[], { text: content, entities }: Wire.TextPart) {
  let offset = 0
  for (const entity of entities ?? []) {
    const end = entity.offset + entity.length
    if (entity.offset < offset || entity.length <= 0 || end > content.length) continue
    if (entity.offset > offset) elements.push(text(content.slice(offset, entity.offset)))
    const value = content.slice(entity.offset, end)
    switch (entity.type) {
      case 'mention': elements.push(at(entity.userId, { name: value.replace(/^@/, '') })); break
      case 'mention-all': elements.push(Element('at', { type: 'all' })); break
      case 'qq-face': elements.push(Element('qqnt:face', { id: entity.faceId, name: value })); break
    }
    offset = end
  }
  if (offset < content.length) elements.push(text(content.slice(offset)))
}

function decodeMedia(bot: CrossgramQqntBot, media: Wire.Media) {
  const src = bot.assetUrl('files', media.locator)
  const attrs = { title: media.name, width: media.width, height: media.height, size: media.size }
  if (media.kind === 'image') return image(src, attrs)
  if (media.voice) return audio(src, { ...attrs, duration: media.duration })
  if (media.mimeType?.startsWith('video/')) {
    return video(src, {
      ...attrs,
      duration: media.duration,
      poster: media.preview && bot.assetUrl('files', media.preview.locator),
    })
  }
  return file(src, attrs)
}

export function decodeMessage(bot: CrossgramQqntBot, message: Wire.Message, conversation?: Wire.Conversation): Universal.Message {
  const { id, conversationId, sender, senderId, replyToId } = message
  // v36 uses QQ group numbers and QQNT user UIDs as conversation IDs.
  conversation ??= { id: conversationId, kind: /^(?:2:|\d+$)/.test(conversationId) ? 'group' : 'direct' }
  const user = decodeUser(bot, sender ?? { id: senderId })
  const channel = decodeChannel(conversation)
  const guild = conversation.kind === 'group' ? decodeGuild(bot, conversation) : undefined
  const elements: Element[] = []
  for (const part of message.parts) {
    switch (part.type) {
      case 'text': appendText(elements, part); break
      case 'markdown': elements.push(text(part.content)); break
      case 'media': elements.push(decodeMedia(bot, part.media)); break
      case 'sticker': {
        const { title, width, height, reference } = part.sticker
        elements.push(image(bot.assetUrl('stickers', reference), { title, width, height }))
        break
      }
      case 'multi-forward': elements.push(Element('qqnt:forward', { title: part.title, preview: part.preview })); break
      case 'card': {
        const { title, description, url } = part.card
        elements.push(url ? Element('a', { href: url }, [text(title)]) : text(title))
        if (description) elements.push(text(`\n${description}`))
        break
      }
    }
  }
  if (!elements.length && message.serviceAction) {
    const action = message.serviceAction
    elements.push(text(action.type === 'phone-call' ? '[QQ call]' : action.text))
  }
  return {
    id, channel, guild, user, elements,
    member: sender?.alias ? { nick: sender.alias } : undefined,
    content: (replyToId ? quote(replyToId).toString() : '') + elements.join(''),
    quote: replyToId ? { id: replyToId } : undefined,
    createdAt: message.timestamp * 1000,
  }
}

type Upload = { type: 'upload', kind: Wire.SendMedia['kind'], attrs: Element['attrs'] }
type Part = Wire.TextPart | Upload
const mediaKinds = { img: 'image', video: 'video', audio: 'voice', file: 'file' } as const

// Multiple media items are chunked with 32-bit big-endian sizes, ending each item with a zero frame.
async function* frameUploads(streams: ReadableStream<Uint8Array>[]) {
  for (const stream of streams) {
    for await (const data of stream) {
      for (let i = 0; i < data.length; i += 1024 * 1024) {
        const chunk = data.subarray(i, i + 1024 * 1024)
        const header = Buffer.allocUnsafe(4)
        header.writeUInt32BE(chunk.length)
        yield header
        yield chunk
      }
    }
    yield Buffer.alloc(4)
  }
}

export class CrossgramQqntMessageEncoder extends MessageEncoder<CrossgramQqntBot> {
  private parts: Part[] = []
  private replyToId?: string

  constructor(bot: Bot, channelId: string, referrer?: unknown, options?: Universal.SendOptions) {
    super(bot as CrossgramQqntBot, channelId, referrer, options)
  }

  private appendText(value: string) {
    if (!value) return
    const last = this.parts.at(-1)
    if (last?.type === 'text') last.text += value
    else this.parts.push({ type: 'text', text: value })
  }

  async visit({ type, attrs, children }: Element) {
    switch (type) {
      case 'text': this.appendText(attrs.content); return
      case 'br': this.appendText('\n'); return
      case 'at': {
        const all = attrs.type === 'all'
        if (!all && !attrs.id) throw new Error('QQ mentions must target a user or everyone')
        const value = `@${all ? '全体成员' : (attrs.name || attrs.id)}`
        const entity = { offset: 0, length: value.length }
        this.parts.push({
          type: 'text', text: value,
          entities: [all
            ? { ...entity, type: 'mention-all' }
            : { ...entity, type: 'mention', userId: String(attrs.id) }],
        })
        return
      }
      case 'emoji': {
        const value = attrs.name ?? `[QQ表情 ${attrs.id}]`
        this.parts.push({
          type: 'text', text: value,
          entities: [{ type: 'qq-face', offset: 0, length: value.length, faceId: String(attrs.id), faceType: 1 }],
        })
        return
      }
      case 'quote': this.replyToId = attrs.id; return
      case 'message':
        await this.flush()
        await this.render(children, true)
        return
      case 'a':
        await this.render(children)
        if (!children.length) this.appendText(attrs.href)
        return
    }
    if (Object.hasOwn(mediaKinds, type)) {
      const kind = mediaKinds[type as keyof typeof mediaKinds]
      // QQ voice messages and group files cannot be mixed with text or another media item.
      const standalone = kind === 'voice' || kind === 'file'
      if (standalone) await this.flush()
      this.parts.push({ type: 'upload', kind, attrs })
      if (standalone) await this.flush()
    } else {
      await this.render(children)
    }
  }

  async flush() {
    if (!this.parts.length) return
    const controller = new AbortController()
    const manifest: Wire.SendManifest = { conversationId: this.channelId, replyToId: this.replyToId }
    const parts: NonNullable<Wire.SendManifest['parts']> = []
    const streams: ReadableStream<Uint8Array>[] = []
    try {
      for (const part of this.parts) {
        if (part.type === 'text') {
          parts.push(part)
          continue
        }
        const { attrs, kind } = part
        const { name, mimeType, size, body } = await this.bot.loadUpload(attrs.src, controller.signal)
        streams.push(body)
        parts.push({
          type: 'media',
          media: {
            kind, name: attrs.title || name || kind,
            mimeType, size,
            width: attrs.width == null ? undefined : Number(attrs.width),
            height: attrs.height == null ? undefined : Number(attrs.height),
            duration: attrs.duration == null ? undefined : Number(attrs.duration),
          },
        })
      }
      // Single standalone voice/file uploads use the legacy `media` field (also used for the voice size limit).
      const single = parts.length === 1 ? parts[0] : undefined
      if (!streams.length) manifest.textParts = parts as Wire.TextPart[]
      else if (single?.type === 'media') manifest.media = [single.media]
      else manifest.parts = parts
      if (streams.length > 1) manifest.mediaFraming = 'length-prefixed-v1'
      let body = streams[0]
      if (manifest.mediaFraming) {
        const chunks = frameUploads(streams)
        body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            const { done, value } = await chunks.next()
            if (done) controller.close()
            else controller.enqueue(value)
          },
          async cancel() {
            await chunks.return()
          },
        })
      }
      const message = await this.bot.postMessage(manifest, body, controller.signal)
      this.results.push(message)
      this.parts = []
      this.replyToId = undefined
    } finally {
      controller.abort()
    }
  }
}

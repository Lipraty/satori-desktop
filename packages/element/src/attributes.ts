import type { Element } from '@cordisjs/element'

const prefix = 'internal:'
const dotSegment = /(?:^|\/)(?:\.|%2e){1,2}(?=\/|$)/i

export function text(value: unknown) {
  if (typeof value === 'string' && value) return value
}

export function sanitizeExternalUrl(input: unknown) {
  if (typeof input !== 'string' || !input) return
  const url = URL.parse(input)
  if (url?.protocol === 'http:' || url?.protocol === 'https:') return url.href
}

export function resolveMedia(src: unknown, mediaBase: string) {
  if (typeof src !== 'string' || !src) return
  if (!src.startsWith(prefix)) return sanitizeExternalUrl(src)
  const key = src.slice(prefix.length)
  const path = key.split('?', 1)[0]
  if (/[\s\u0000-\u001f\u007f#]/u.test(key) || path.includes('\\') || dotSegment.test(path)) return
  if (/^[^/]+\/[^/]+\/.+$/u.test(path)) return mediaBase + key
}

export function mention(attrs: Element['attrs']) {
  return '@' + (attrs.type === 'all' || attrs.id === 'all' ? 'all'
    : attrs.type === 'here' ? 'here' : text(attrs.name) ?? text(attrs.id) ?? text(attrs.role) ?? 'unknown')
}

export function channelMention(attrs: Element['attrs']) {
  return '#' + (text(attrs.name) ?? text(attrs.id) ?? 'unknown')
}

export function emojiName(attrs: Element['attrs']) {
  return text(attrs.name) ?? text(attrs.id) ?? '[Emoji]'
}

export function quote({ attrs, children }: Element) {
  const sender = children.find(child => child.type === 'author')
  const user = children.find(child => child.type === 'user')
  const member = children.find(child => child.type === 'member')
  const channel = children.find(child => child.type === 'channel')
  const id = text(attrs.id)
  const body = children.filter(child => child !== sender && child !== user && child !== member && child !== channel)
  const content = body.length ? body : text(attrs.content) ?? text(attrs.text) ?? ''
  const author = text(sender?.attrs.name) ?? text(sender?.toString(true)) ?? text(attrs.name)
    ?? text(member?.attrs.nick) ?? text(member?.attrs.name) ?? text(user?.attrs.nick)
    ?? text(user?.attrs.name) ?? text(user?.attrs.id) ?? text(sender?.attrs.id)
  return { id, channelId: text(channel?.attrs.id) ?? text(attrs.channelId), author, content }
}

export function imageAlt(attrs: Element['attrs']) {
  return text(attrs.alt) ?? text(attrs.title) ?? 'Image'
}

export function fileName(attrs: Element['attrs']) {
  return text(attrs.name) ?? text(attrs.filename) ?? text(attrs.title) ?? 'Attachment'
}

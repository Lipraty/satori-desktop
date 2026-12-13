import { Element as createElement, escape, isElement, parse, text, unescape } from '@cordisjs/element'
import type { Element as CordisElement } from '@cordisjs/element'

export type Element = CordisElement
export const Element = Object.assign(createElement, { escape, isElement, parse, text, unescape })
export { Element as default, Element as h, Element as segment, escape, parse, unescape }

const internalUrl = /^internal[:/](([^/?#]+)\/([^/?#]+)\/([^/?#][^?#]*))(\?[^#]*)?$/
// Reject segments that can change structure after URL normalization or decoding.
const unsafePath = /[ \\]|%(?:25)*(?:[01][\da-f]|2f|5c|7f)|(?:^|\/)(?:\.|%(?:25)*2e){1,2}(?:\/|$)/i
const unsafeUrl = /[\x00-\x1f\x7f]|%(?:25)*00/i

export function parseInternalUrl(input: string): { platform: string, selfId: string, path: string, search: string } | undefined {
  const match = internalUrl.exec(input)
  if (!match || unsafePath.test(match[1]) || unsafeUrl.test(input)) return
  const [, , platform, selfId, path, search = ''] = match
  return { platform, selfId, path, search }
}

export function sanitizeExternalUrl(input: string): string | undefined {
  try {
    const url = new URL(input)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href
  } catch {
    return undefined
  }
}

export function parseMessageContent(content: string): Element[] {
  return Element.parse(content)
}

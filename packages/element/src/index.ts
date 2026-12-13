import { parse, type Element } from '@cordisjs/element'
import { parseInternalMedia } from '@satoriapp/protocol/media'

export function sanitizeExternalUrl(input: string) {
  const url = URL.parse(input)
  if (url?.protocol === 'http:' || url?.protocol === 'https:') return url.href
}

export function resolveMedia(src: string, mediaBase: string) {
  return parseInternalMedia(src) ? mediaBase + src.slice('internal:'.length) : sanitizeExternalUrl(src)
}

type ElementPreviews = ReadonlyMap<string, { preview?: (attrs: Record<string, unknown>) => string }>

function textValue(value: unknown) {
  return typeof value === 'string' ? value : ''
}

function elementsText(nodes: Element[], elements: ElementPreviews): string {
  let result = ''
  for (const { type, attrs, children } of nodes) {
    switch (type) {
      case 'text': result += textValue(attrs.content); break
      case 'br': result += '\n'; break
      case 'p': result += elementsText(children, elements) + '\n'; break
      case 'at': result += '@' + (attrs.type === 'all' || attrs.id === 'all' ? 'all' : textValue(attrs.name) || textValue(attrs.id) || 'unknown'); break
      case 'img': result += '[Image]'; break
      case 'audio': result += '[Audio]'; break
      case 'video': result += '[Video]'; break
      case 'file': result += '[File]'; break
      case 'quote': result += children.length ? elementsText(children, elements) : textValue(attrs.content) || textValue(attrs.text) || '[Quote]'; break
      case 'a': result += children.length ? elementsText(children, elements) : textValue(attrs.href) || '[Link]'; break
      default: result += elements.get(type)?.preview?.(attrs) ?? (children.length ? elementsText(children, elements) : `[${type}]`)
    }
  }
  return result
}

export function messageText(content: string, elements: ElementPreviews): string {
  return elementsText(parse(content), elements)
}

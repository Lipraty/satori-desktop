import { parse, type Element } from '@cordisjs/element'
import { channelMention, emojiName, mention, sanitizeExternalUrl, text } from './attributes.ts'

export { resolveMedia, sanitizeExternalUrl } from './attributes.ts'

type ElementPreviews = ReadonlyMap<string, { preview?: (attrs: Record<string, unknown>) => string }>

function elementsText(nodes: readonly Element[], elements: ElementPreviews): string {
  let result = ''
  for (const { type, attrs, children } of nodes) {
    switch (type) {
      case 'text': result += text(attrs.content) ?? ''; break
      case 'br': result += '\n'; break
      case 'p':
        if (result && !result.endsWith('\n')) result += '\n'
        result += elementsText(children, elements) + '\n'
        break
      case 'at': result += mention(attrs); break
      case 'sharp': result += channelMention(attrs); break
      case 'emoji': result += emojiName(attrs); break
      case 'img': result += '[Image]'; break
      case 'audio': result += '[Audio]'; break
      case 'video': result += '[Video]'; break
      case 'file': result += '[File]'; break
      case 'quote':
      case 'author': break
      case 'b': case 'strong': case 'i': case 'em': case 'u': case 'ins':
      case 's': case 'del': case 'spl': case 'code': case 'sup': case 'sub':
        result += elementsText(children, elements); break
      case 'a': result += children.length ? elementsText(children, elements) : sanitizeExternalUrl(attrs.href) ?? '[Link]'; break
      default: result += elements.get(type)?.preview?.(attrs) ?? (children.length ? elementsText(children, elements) : `[${type}]`)
    }
  }
  return result
}

export function messageText(content: string | readonly Element[], elements: ElementPreviews): string {
  return elementsText(typeof content === 'string' ? parse(content) : content, elements)
}

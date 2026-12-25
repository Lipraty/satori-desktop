<script lang="ts">
import { parse, type Element } from '@cordisjs/element'
import { FileText } from '@lucide/vue'
import { Button, Dialog, DialogContent, DialogTitle, ScopedComponent, useContext, useElements } from '@satoriapp/ui'
import { computed, defineComponent, Fragment, h, ref, shallowRef, type PropType, type VNodeChild } from 'vue'
import { channelMention, emojiName, fileName, imageAlt, mention, quote, resolveMedia, sanitizeExternalUrl, text } from '../src/attributes.ts'
import { messageText } from '../src/index.ts'

type QuoteTarget = { author?: string, content: string, seq?: string }

const linkAttributes = { target: '_blank', rel: 'noopener noreferrer' }

export default defineComponent({
  name: 'MessageContent',
  props: {
    content: { type: String, required: true },
    lookupMessage: Function as PropType<(id: string, channelId?: string) => QuoteTarget | undefined>,
  },
  emits: { locate: (seq: string) => !!seq },
  setup(props, { emit, slots }) {
    const elements = useElements()
    const ctx = useContext()
    const mediaBase = ctx.get('mediaBase')!
    const desktop = !!window.sadDesktop
    const message = computed(() => parse(props.content))
    const brokenImages = ref<Set<string>>()
    const preview = shallowRef<{ src: string, alt: string }>()

    function markBroken(src: string) {
      (brokenImages.value ??= new Set()).add(src)
    }

    function caption(label: string) {
      return h('span', { class: 'text-xs text-muted-foreground' }, label)
    }

    function renderQuote(content: string | Element[], author?: string, target?: QuoteTarget) {
      const summary = messageText(content, elements).replace(/\s+/g, ' ').trim()
        || (target && messageText(target.content, elements).replace(/\s+/g, ' ').trim())
      const sender = author ?? target?.author
      const classes = 'my-1 block h-auto w-full max-w-80 overflow-hidden rounded-md border-0 border-s-[3px] border-s-primary/60 bg-primary/[0.06] px-2 py-1 text-start text-xs font-normal'
      const children = [
        sender && h('strong', { class: 'block truncate font-medium text-primary dark:text-chart-1' }, sender),
        h('span', { class: 'block truncate text-muted-foreground' }, summary || 'Original message unavailable'),
      ]
      const seq = target?.seq
      if (!seq) return h('blockquote', { class: classes }, children)
      return h(Button, {
        type: 'button', variant: 'ghost', class: classes + ' hover:bg-primary/10',
        title: 'Go to original message', onClick: () => emit('locate', seq),
      }, () => children)
    }

    function renderElement(element: Element, index: number): VNodeChild {
      const { type, attrs, children } = element
      const custom = elements.get(type)
      if (custom) {
        return h(Fragment, { key: index }, [h(ScopedComponent, {
          ctx: custom.ctx, component: custom.component, bindings: { element }, key: custom.key,
        })])
      }
      switch (type) {
        case 'text': return text(attrs.content)
        case 'br': return h('br')
        case 'p': return h('p', children.map(renderElement))
        case 'b': case 'strong': case 'i': case 'em': case 'u': case 'ins':
        case 's': case 'del': case 'sup': case 'sub':
          return h(type, children.map(renderElement))
        case 'code': return h('code', { class: 'rounded bg-muted px-1' }, children.map(renderElement))
        case 'spl': return children.map(renderElement)
        case 'at':
        case 'sharp':
          return h('span', { class: 'rounded-md bg-primary/10 px-1 text-primary dark:text-chart-1' },
            type === 'at' ? mention(attrs) : channelMention(attrs))
        case 'emoji': return emojiName(attrs)
        case 'author': return null
        case 'quote': {
          const { id, channelId, content, author } = quote(element)
          return renderQuote(content, author, id ? props.lookupMessage?.(id, channelId) : undefined)
        }
        case 'a': {
          const href = sanitizeExternalUrl(attrs.href)
          const label = children.length ? children.map(renderElement) : href ?? 'Link'
          if (!href) return h('span', label)
          const link = { href, class: 'text-primary underline underline-offset-2 dark:text-chart-1' }
          if (!desktop) return h('a', { ...linkAttributes, ...link }, label)
          return h('a', {
            ...link,
            onClick(event: MouseEvent) {
              event.preventDefault()
              void ctx.rpc.call('native.openExternal', href).catch(error => ctx.logger.warn('Failed to open a message link: %o', error))
            },
          }, label)
        }
        case 'img': {
          const src = resolveMedia(attrs.src, mediaBase)
          const alt = imageAlt(attrs)
          if (!src || brokenImages.value?.has(src)) return caption(alt + ' unavailable')
          return h(Button, {
            type: 'button', variant: 'ghost', 'aria-label': `Preview ${alt}`,
            class: 'block h-auto w-full max-w-70 rounded-lg border-0 p-0',
            onClick: () => { preview.value = { src, alt } },
          }, () => h('img', { class: 'max-h-60 max-w-full rounded-lg object-contain', src, alt, loading: 'lazy', decoding: 'async', onError: () => markBroken(src) }))
        }
        case 'audio':
        case 'video': {
          const src = resolveMedia(attrs.src, mediaBase)
          return src ? h(type, { class: 'block max-w-full rounded-lg', src, controls: true, preload: 'none' }) : caption(`${type === 'audio' ? 'Audio' : 'Video'} unavailable`)
        }
        case 'file': {
          const src = resolveMedia(attrs.src, mediaBase)
          const name = fileName(attrs)
          return src ? h('a', { ...linkAttributes, class: 'inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-xs text-foreground hover:underline', href: src, download: name }, [
            h(FileText, { class: 'size-4 shrink-0' }), name,
          ]) : caption(name + ' unavailable')
        }
        default: return children.length ? children.map(renderElement)
          : h('span', { class: 'rounded-md bg-muted px-1.5 text-xs text-muted-foreground' }, `[${type}]`)
      }
    }

    function renderPreview({ src, alt }: NonNullable<typeof preview.value>) {
      return h(Dialog, {
        open: true,
        'onUpdate:open': (open: boolean) => { if (!open) preview.value = undefined },
      }, () => h(DialogContent, {
        class: 'w-fit sm:max-w-[calc(100%-2rem)] pt-14',
        'aria-describedby': undefined,
      }, () => [
        h(DialogTitle, { class: 'sr-only' }, () => `Image preview: ${alt}`),
        brokenImages.value?.has(src) ? caption(alt + ' unavailable') :
          h('img', { class: 'max-h-[75vh] object-contain', src, alt, onError: () => markBroken(src) }),
      ]))
    }

    return () => {
      const nodes = message.value.map(renderElement)
      if (slots.trailing) nodes.push(slots.trailing())
      if (preview.value) nodes.push(renderPreview(preview.value))
      const single = message.value.length === 1 ? message.value[0].type : undefined
      return h('div', {
        'data-element': single,
        class: 'message-content min-w-0 whitespace-pre-wrap [&_p+p]:mt-1',
      }, nodes)
    }
  },
})
</script>

<script lang="ts">
import { parseInternalUrl, parseMessageContent, sanitizeExternalUrl, type Element } from '@satoriapp/element'
import { FluentIcon, ScopedComponent, useContext, useElements } from '@satoriapp/ui'
import { computed, defineComponent, Fragment, h, ref, shallowRef, type VNodeChild } from 'vue'

const linkAttributes = { target: '_blank', rel: 'noopener noreferrer' }

function text(value: unknown) {
  if (typeof value === 'string' && value) return value
}

export default defineComponent({
  name: 'MessageContent',
  props: { content: { type: String, required: true } },
  setup(props) {
    const elements = useElements()
    const ctx = useContext()
    const mediaBase = ctx.get('mediaBase') ?? '/media/internal/'
    const native: { openExternal(url: string): Promise<void> } | undefined = ctx.get('native')
    const message = computed(() => parseMessageContent(props.content))
    const brokenImages = ref<Set<string>>()
    const preview = shallowRef<{ src: string, alt: string }>()

    function resolveMedia(value: unknown) {
      const src = text(value)
      if (!src) return
      const internal = parseInternalUrl(src)
      if (!internal) return sanitizeExternalUrl(src)
      return `${mediaBase}${internal.platform}/${internal.selfId}/${internal.path}${internal.search}`
    }

    function markBroken(src: string) {
      (brokenImages.value ??= new Set()).add(src)
    }

    function caption(label: string) {
      return h('span', { class: 'fluent-caption unavailable' }, label)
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
        case 'at': return h('span', { class: 'pill mention' }, '@' +
          (attrs.type === 'all' || attrs.id === 'all' ? 'all' : text(attrs.name) ?? text(attrs.id) ?? 'unknown'))
        case 'quote': return h('blockquote', children.length ? children.map(renderElement) :
          text(attrs.content) ?? text(attrs.text) ?? 'Quoted message')
        case 'a': {
          const address = text(attrs.href)
          const href = address && sanitizeExternalUrl(address)
          const label = children.length ? children.map(renderElement) : href ?? 'Link'
          if (!href) return h('span', label)
          if (!native?.openExternal) return h('a', { ...linkAttributes, href }, label)
          return h('a', {
            href,
            onClick(event: MouseEvent) {
              event.preventDefault()
              void native.openExternal(href).catch(() => ctx.logger.warn('Failed to open a message link.'))
            },
          }, label)
        }
        case 'img': {
          const src = resolveMedia(attrs.src)
          const alt = text(attrs.alt) ?? text(attrs.title) ?? 'Image'
          if (!src || brokenImages.value?.has(src)) return caption(alt + ' unavailable')
          return h('button', {
            class: 'thumbnail', type: 'button', 'aria-label': `Preview ${alt}`,
            onClick: () => { preview.value = { src, alt } },
          }, [h('img', { src, alt, loading: 'lazy', decoding: 'async', onError: () => markBroken(src) })])
        }
        case 'audio':
        case 'video': {
          const src = resolveMedia(attrs.src)
          return src ? h(type, { src, controls: true, preload: 'none' }) : caption(`${type === 'audio' ? 'Audio' : 'Video'} unavailable`)
        }
        case 'file': {
          const src = resolveMedia(attrs.src)
          const name = text(attrs.name) ?? text(attrs.filename) ?? text(attrs.title) ?? 'Attachment'
          return src ? h('a', { ...linkAttributes, class: 'pill attachment', href: src, download: name }, [
            h(FluentIcon, { name: 'Document', size: 16 }), name,
          ]) : caption(name + ' unavailable')
        }
        default: return h('span', { class: 'pill unknown' }, `[${type}]`)
      }
    }

    function renderPreview({ src, alt }: NonNullable<typeof preview.value>) {
      return h('dialog', {
        'aria-label': `Image preview: ${alt}`,
        onVnodeMounted: ({ el }) => (el as HTMLDialogElement).showModal(),
        onClose: () => { preview.value = undefined },
      }, [
        h('form', { method: 'dialog' }, [h('button', { type: 'submit', class: 'fluent-button' }, 'Close preview')]),
        brokenImages.value?.has(src) ? caption(alt + ' unavailable') : h('img', { src, alt, onError: () => markBroken(src) }),
      ])
    }

    return () => {
      const nodes = message.value.map(renderElement)
      if (preview.value) nodes.push(renderPreview(preview.value))
      return h('div', { class: 'message-content' }, nodes)
    }
  },
})
</script>

<style scoped>
.message-content { margin-block-start: 2px; white-space: pre-wrap; }
p { margin: 0; }
p + p { margin-block-start: 4px; }
a { color: var(--colorBrandForeground1); }
blockquote {
  margin: 4px 0;
  padding: 4px 8px;
  border-inline-start: 2px solid var(--colorNeutralStrokeAccessible);
  border-radius: var(--borderRadiusMedium);
  background: var(--colorNeutralBackgroundHover);
  color: var(--colorNeutralForeground2);
}
.pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding-inline: 6px;
  border-radius: var(--borderRadiusLarge);
  font-size: var(--fontSizeBase200);
  line-height: var(--lineHeightBase200);
}
.mention { background: var(--colorBrandBackground2); color: var(--colorBrandForeground1); }
.attachment, .unknown { background: var(--colorNeutralBackgroundHover); color: var(--colorNeutralForeground2); }
.attachment { padding-block: 2px; }
.attachment svg { flex: none; }
.thumbnail {
  display: inline-block;
  max-width: 100%;
  padding: 0;
  border: 0;
  border-radius: var(--borderRadiusLarge);
  background: transparent;
  vertical-align: middle;
}
.thumbnail img {
  display: block;
  max-width: min(100%, 280px);
  max-height: 240px;
  border-radius: inherit;
  object-fit: contain;
}
.unavailable { color: var(--colorNeutralForeground3); }
audio, video { display: block; max-width: 100%; }
video { border-radius: var(--borderRadiusLarge); }
dialog {
  max-width: calc(100vw - 32px);
  padding: 12px;
  border: 1px solid var(--colorNeutralStroke1);
  border-radius: var(--borderRadiusLarge);
  background: var(--colorNeutralBackground1);
  color: var(--colorNeutralForeground1);
  white-space: normal;
}
dialog::backdrop { background: rgb(0 0 0 / 55%); }
dialog form { margin-block-end: 8px; text-align: end; }
dialog img { display: block; max-width: 100%; max-height: 75vh; object-fit: contain; }
</style>

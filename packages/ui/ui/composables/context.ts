import type { Context } from 'cordis'
import { computed, defineComponent, h, inject, onErrorCaptured, provide, shallowReactive, shallowReadonly, shallowRef, type Component as VueComponentType, type InjectionKey, type PropType } from 'vue'

export type VueComponent = VueComponentType

export interface PageRegistration {
  /** Optional navigation target independent of the route chosen by the page. */
  readonly id?: string
  readonly path: string
  readonly title: string
  readonly icon?: VueComponent
  readonly activeIcon?: VueComponent
  readonly placement?: 'top' | 'bottom'
  readonly order?: number
  /** Render your own panel and heading instead of the standard single-panel view. */
  readonly layout?: 'custom'
  readonly component: VueComponent
}

export interface SlotRegistration {
  readonly name: string
  readonly id?: string
  readonly order?: number
  readonly component: VueComponent
}

export interface PageContribution extends PageRegistration {
  readonly ctx: Context
  readonly key: symbol
}

export interface SlotContribution extends SlotRegistration {
  readonly ctx: Context
  readonly key: symbol
}

export interface ElementContribution {
  readonly component: VueComponent
  readonly ctx: Context
  readonly key: symbol
  readonly preview?: (attrs: Record<string, unknown>) => string
}

declare module 'cordis' {
  interface Context {
    element(tag: string, component: VueComponent, preview?: ElementContribution['preview']): () => void
  }
}

const elementsKey: InjectionKey<ReadonlyMap<string, ElementContribution>> = Symbol('satori:elements')
const navigationKey: InjectionKey<(path: string, bindings?: Record<string, unknown>) => void> = Symbol('satori:navigation')
export type SlotContributions = ReadonlyMap<string, readonly SlotContribution[]>
const slotsKey: InjectionKey<SlotContributions> = Symbol('satori:slots')
const emptySlot: readonly SlotContribution[] = []

export function provideSlotContributions(slots: SlotContributions) {
  provide(slotsKey, slots)
}

export function useSlotContributions(name: string | (() => string)) {
  const slots = inject(slotsKey)
  if (!slots) throw new Error('useSlotContributions() must be called inside WebUI')
  return computed(() => slots.get(typeof name === 'string' ? name : name()) ?? emptySlot)
}

export function provideNavigation(navigate: (path: string, bindings?: Record<string, unknown>) => void) {
  provide(navigationKey, navigate)
}

export function useNavigation() {
  const navigate = inject(navigationKey)
  if (!navigate) throw new Error('useNavigation() must be called inside WebUI')
  return navigate
}

export function createElementRegistry(ctx: Context): ReadonlyMap<string, ElementContribution> {
  const elements = shallowReactive(new Map<string, ElementContribution>())
  const candidates = new Map<string, Set<ElementContribution>>()
  ctx.provide('element', function (this: Context, tag: string, component: VueComponent, preview?: ElementContribution['preview']) {
    return this.effect(() => {
      const key = Symbol(tag)
      const entry = preview ? { component, ctx: this, key, preview } : { component, ctx: this, key }
      const entries = candidates.get(tag) ?? new Set<ElementContribution>()
      entries.add(entry)
      if (entries.size === 1) {
        candidates.set(tag, entries)
        elements.set(tag, entry)
      }
      return () => {
        entries.delete(entry)
        if (!entries.size) {
          candidates.delete(tag)
          elements.delete(tag)
        } else if (elements.get(tag) === entry) {
          elements.set(tag, entries.values().next().value!)
        }
      }
    })
  })
  return shallowReadonly(elements)
}

export function provideElements(elements: ReadonlyMap<string, ElementContribution>) {
  provide(elementsKey, elements)
}

export function useElements(): ReadonlyMap<string, ElementContribution> {
  const elements = inject(elementsKey)
  if (!elements) throw new Error('useElements() must be called inside WebUI')
  return elements
}

const contextKey: InjectionKey<Context> = Symbol('satori:context')

export function provideContext(ctx: Context) {
  provide(contextKey, ctx)
}

export function useContext(): Context {
  const ctx = inject(contextKey)
  if (!ctx) throw new Error('useContext() must be called from a registered UI component')
  return ctx
}

export const ScopedComponent = defineComponent({
  name: 'ScopedComponent',
  inheritAttrs: false,
  props: {
    component: { type: [Object, Function] as PropType<VueComponent>, required: true },
    ctx: { type: Object as PropType<Context>, required: true },
    bindings: Object as PropType<Record<string, unknown>>,
  },
  emits: ['failed'],
  setup(props, { emit, slots }) {
    provideContext(props.ctx)
    const failure = shallowRef<string>()
    onErrorCaptured(error => {
      props.ctx.logger.error('UI contribution failed: %o', error)
      // A failed setup can also throw while rendering its incomplete bindings.
      failure.value ??= String(error)
      emit('failed')
      return false
    })
    return () => failure.value === undefined ? h(props.component, props.bindings, slots)
      : import.meta.env.DEV ? h('pre', { role: 'alert', class: 'overflow-auto whitespace-pre-wrap text-destructive' }, failure.value) : null
  },
})

export const SadSlot = defineComponent({
  name: 'SadSlot',
  inheritAttrs: false,
  props: {
    name: { type: String, required: true },
    match: String,
    single: Boolean,
  },
  setup(props, { attrs, slots }) {
    const contributions = useSlotContributions(() => props.name)
    const failed = shallowRef<symbol>()
    return () => {
      const entries = props.match === undefined
        ? contributions.value
        : contributions.value.filter(entry => entry.id === props.match)
      if (!entries.length || (props.single && failed.value === entries[0].key)) return slots.default?.()
      const scoped = (entry: SlotContribution) => h(ScopedComponent, {
        key: entry.key,
        ctx: entry.ctx,
        component: entry.component,
        bindings: attrs,
        onFailed: props.single ? () => { failed.value = entry.key } : undefined,
      })
      return props.single ? scoped(entries[0]) : entries.map(scoped)
    }
  },
})

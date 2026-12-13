import type { Context } from 'cordis'
import { defineComponent, h, shallowReactive } from 'vue'
import { createElementRegistry, ScopedComponent, type SlotContribution, type SlotRegistration, type VueComponent } from './context.ts'
import { createPageRegistry } from './pages.ts'
import type { Router } from 'vue-router'

export interface ComponentRegistry {
  (components: Readonly<Record<string, VueComponent>>): () => void
  readonly [name: string]: VueComponent | undefined
}

declare module 'cordis' {
  interface Context {
    slot(registration: SlotRegistration): () => void
    components: ComponentRegistry
  }
}

export function createContributionRegistry(ctx: Context, router: Router) {
  const providePages = createPageRegistry(ctx, router)
  const elements = createElementRegistry(ctx)
  const slots = shallowReactive(new Map<string, SlotContribution[]>())
  const componentEntries = shallowReactive(new Map<string, VueComponent[]>())

  ctx.provide('slot', function (this: Context, registration: SlotRegistration) {
    const contribution = { ...registration, ctx: this, key: Symbol(registration.name) }
    return this.effect(() => {
      const { name } = contribution
      const entries = [...(slots.get(name) ?? []), contribution]
      entries.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      slots.set(name, entries)
      return () => {
        const remaining = slots.get(name)!.filter(entry => entry !== contribution)
        if (remaining.length) slots.set(name, remaining)
        else slots.delete(name)
      }
    })
  })

  const register = function (this: Context, components: Readonly<Record<string, VueComponent>>) {
    const owner = this
    return owner.effect(() => {
      const owned = Object.entries(components).map(([name, component]) => {
        const view = defineComponent({
          inheritAttrs: false,
          setup: (_props, { attrs, slots }) => () => h(ScopedComponent, { ctx: owner, component, bindings: attrs }, slots),
        })
        let entries = componentEntries.get(name)
        if (!entries) {
          entries = shallowReactive<VueComponent[]>([])
          componentEntries.set(name, entries)
        }
        entries.push(view)
        return [name, view] as const
      })
      return () => {
        for (const [name, view] of owned) {
          const entries = componentEntries.get(name)!
          entries.splice(entries.indexOf(view), 1)
          if (!entries.length) componentEntries.delete(name)
        }
      }
    })
  }
  ctx.provide('components', new Proxy(register as ComponentRegistry, {
    get: (target, name, receiver) => typeof name === 'string' ? componentEntries.get(name)?.at(-1) : Reflect.get(target, name, receiver),
  }))
  return { elements, slots, providePages }
}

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
  const candidates = new Map<string, Set<VueComponent>>()
  const active = shallowReactive(new Map<string, VueComponent>())

  ctx.provide('slot', function (this: Context, registration: SlotRegistration) {
    const contribution = { ...registration, ctx: this, key: Symbol(registration.name) }
    return this.effect(() => {
      const { name } = contribution
      const current = slots.get(name)
      if (current) {
        const entries = [...current, contribution]
        entries.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        slots.set(name, entries)
      } else slots.set(name, [contribution])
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
        const entries = candidates.get(name)
        if (entries) entries.add(view)
        else candidates.set(name, new Set([view]))
        active.set(name, view)
        return [name, view] as const
      })
      return () => {
        for (const [name, view] of owned) {
          const entries = candidates.get(name)!
          entries.delete(view)
          if (!entries.size) {
            candidates.delete(name)
            active.delete(name)
          } else if (active.get(name) === view) {
            let latest = entries.values().next().value!
            for (const candidate of entries) latest = candidate
            active.set(name, latest)
          }
        }
      }
    })
  }
  ctx.provide('components', new Proxy(register as ComponentRegistry, {
    get: (target, name, receiver) => typeof name === 'string' ? active.get(name) : Reflect.get(target, name, receiver),
  }))
  return { elements, slots, providePages }
}

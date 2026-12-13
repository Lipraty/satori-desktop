import type { Context } from 'cordis'
import { computed, defineComponent, h, inject, provide, shallowReactive, shallowRef, type ComputedRef, type InjectionKey, type VNode } from 'vue'
import { RouterView, useRoute, type RouteLocationNormalizedLoaded, type Router } from 'vue-router'
import { provideNavigation, ScopedComponent, type PageContribution, type PageRegistration, type VueComponent } from './context.ts'

interface Page extends PageContribution {
  view: VueComponent
}

declare module 'cordis' {
  interface Context {
    page(registration: PageRegistration): () => void
  }
}

const pagesKey: InjectionKey<ComputedRef<readonly Page[]>> = Symbol('satori:pages')
const empty = { render: () => null }

export function createPageRegistry(ctx: Context, router: Router) {
  const paths = shallowReactive(new Map<string, { candidates: Set<Page>; removeRoute: () => void }>())
  const pages = computed(() => [...paths.values()].map(group => group.candidates.values().next().value!).sort((a, b) =>
    Number(a.placement === 'bottom') - Number(b.placement === 'bottom')
    || Number(a.order === undefined) - Number(b.order === undefined)
    || (a.order ?? 0) - (b.order ?? 0),
  ))
  const selection = shallowRef<{ path: string; props: Record<string, unknown> }>()
  let queued = false
  function rematch() {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (!ctx.fiber.isRunning) return
      const route = router.currentRoute.value
      if (router.resolve(route.fullPath).name !== route.name)
        void router.replace(route.fullPath).catch(error => ctx.logger.error(error))
    })
  }

  ctx.effect(() => router.addRoute({ path: '/:pathMatch(.*)*', component: empty }))
  ctx.effect(() => router.afterEach((to, _from, failure) => {
    if (!failure && selection.value?.path !== to.fullPath) selection.value = undefined
  }))
  ctx.provide('page', function (this: Context, registration: PageRegistration) {
    const owner = this
    return owner.effect(() => {
      const { path, component } = registration
      const view = defineComponent({
        setup: () => () => h(ScopedComponent, {
          ctx: owner,
          component,
          bindings: selection.value?.path === router.currentRoute.value.fullPath ? selection.value?.props : undefined,
        }),
      })
      const page: Page = { ...registration, ctx: owner, key: Symbol(path), view }
      let route = paths.get(path)
      if (route) route.candidates.add(page)
      else {
        const removeRoute = router.addRoute({ path, name: page.key, component: view })
        route = { candidates: new Set([page]), removeRoute }
        paths.set(path, route)
        rematch()
      }
      return () => {
        const group = paths.get(path)!
        const active = group.candidates.values().next().value === page
        group.candidates.delete(page)
        if (!active) return
        group.removeRoute()
        const next = group.candidates.values().next().value
        if (next) {
          paths.set(path, { candidates: group.candidates,
            removeRoute: router.addRoute({ path, name: next.key, component: next.view }) })
        } else paths.delete(path)
        rematch()
      }
    })
  })

  return function providePages() {
    provide(pagesKey, pages)
    provideNavigation((path, bindings) => {
      const to = router.resolve(path)
      selection.value = bindings ? { path: to.fullPath, props: bindings } : undefined
      void router.push(to.fullPath).catch(error => ctx.logger.error(error))
    })
  }
}

export function usePages() {
  const pages = inject(pagesKey)
  if (!pages) throw new Error('usePages() must be called inside WebUI')
  return pages
}

export function useActivePage() {
  const pages = usePages()
  const route = useRoute()
  return computed(() => pages.value.find(page => page.key === route.name) ?? pages.value[0])
}

export const PageOutlet = defineComponent({
  name: 'PageOutlet',
  setup(_props, { slots }) {
    const active = useActivePage()
    return () => h(RouterView, null, {
      default: ({ Component, route }: { Component?: VNode; route: RouteLocationNormalizedLoaded }) => {
        const page = active.value
        if (!page) return slots.default?.()
        return Component && route.name === page.key ? Component : h(page.view, { key: page.key })
      },
    })
  },
})

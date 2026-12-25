import type { Context } from 'cordis'
import { computed, defineComponent, h, inject, provide, shallowReactive, shallowRef, type ComputedRef, type InjectionKey, type VNode } from 'vue'
import { RouterView, useRoute, useRouter, type RouteLocationNormalizedLoaded, type Router } from 'vue-router'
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
  const paths = shallowReactive(new Map<string, Page[]>())
  const pages = computed(() => Array.from(paths.values(), entries => entries[0]).sort((a, b) =>
    Number(a.placement === 'bottom') - Number(b.placement === 'bottom')
    || Number(a.order === undefined) - Number(b.order === undefined)
    || (a.order ?? 0) - (b.order ?? 0),
  ))
  const selection = shallowRef<{ path: string; props: Record<string, unknown> }>()
  let navigation: Promise<unknown> | undefined
  let queued = false
  function rematch() {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (navigation || !ctx.fiber.isRunning) return
      const route = router.currentRoute.value
      if (router.resolve(route.fullPath).name !== route.name)
        void router.replace(route.fullPath).catch(error => ctx.logger.error(error))
    })
  }

  ctx.effect(() => router.addRoute({ path: '/:pathMatch(.*)*', component: empty }))
  ctx.effect(() => router.afterEach((to, _from, failure) => {
    if (failure) return
    if (selection.value?.path !== to.fullPath) selection.value = undefined
    rematch()
  }))
  ctx.provide('page', function (this: Context, registration: PageRegistration) {
    const owner = this
    return owner.effect(() => {
      const { path, component } = registration
      const key = Symbol(path)
      const view = defineComponent({
        setup: () => () => {
          const route = router.currentRoute.value
          return h(ScopedComponent, {
            ctx: owner,
            component,
            // The outlet may already render a replacement while the current route still names its predecessor.
            bindings: selection.value?.path === route.fullPath && router.resolve(route.fullPath).name === key ? selection.value.props : undefined,
          })
        },
      })
      const page: Page = { ...registration, ctx: owner, key, view }
      const entries = paths.get(path) ?? shallowReactive<Page[]>([])
      if (!entries.length) {
        // Vue Router validates the path. Do not publish a page that cannot be routed to.
        router.addRoute({ path, name: key, component: view })
        entries.push(page)
        paths.set(path, entries)
        rematch()
      } else {
        entries.push(page)
      }
      return () => {
        const index = entries.indexOf(page)
        if (index) {
          entries.splice(index, 1)
          return
        }
        router.removeRoute(page.key)
        const next = entries[1]
        if (next) {
          router.addRoute({ path, name: next.key, component: next.view })
          entries.shift()
        } else {
          paths.delete(path)
        }
        rematch()
      }
    })
  })

  return function providePages() {
    provide(pagesKey, pages)
    provideNavigation((path, bindings) => {
      const to = router.resolve(path)
      selection.value = bindings ? { path: to.fullPath, props: bindings } : undefined
      const pending = router.push(to.fullPath)
      navigation = pending
      void pending.catch(error => ctx.logger.error(error)).finally(() => {
        if (navigation !== pending) return
        navigation = undefined
        rematch()
      })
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
  const router = useRouter()
  return computed(() => {
    const available = pages.value
    const name = router.resolve(route.fullPath).name
    return available.find(page => page.key === name) ?? available[0]
  })
}

export const PageOutlet = defineComponent({
  name: 'PageOutlet',
  setup(_props, { slots }) {
    const active = useActivePage()
    return () => h(RouterView, null, {
      default: ({ Component, route }: { Component?: VNode; route: RouteLocationNormalizedLoaded }) => {
        const page = active.value
        if (!page) return slots.default?.()
        return Component && route.name === page.key ? Component : h(page.view)
      },
    })
  },
})

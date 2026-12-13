import Rpc from '@satoriapp/rpc'
import { createHttpTransport } from '@satoriapp/rpc-http'
import { Context, defineComponent } from 'cordis'
import { createApp, ref, shallowReactive } from 'vue'
import { createMemoryHistory, createRouter, createWebHistory } from 'vue-router'
import Bootstrap from './Bootstrap.vue'
import UiPluginLoader from './connection/loader.ts'
import { createContributionRegistry } from './composables/contributions.ts'
import { SadSlot } from './index.ts'

const Browser = defineComponent({
  name: 'sad:webui',
  apply(ctx) {
    const desktop = window.sadDesktop
    const transport = desktop ?? createHttpTransport(ctx)
    const router = createRouter({ history: desktop ? createMemoryHistory() : createWebHistory(), routes: [] })
    const contributions = createContributionRegistry(ctx, router)
    const connected = ref(true)
    const status = shallowReactive<{ pending: boolean; error?: string }>({ pending: true })

    ctx.provide('mediaBase', desktop ? 'sad-media://local/internal/' : '/media/internal/')
    if (desktop) ctx.provide('native', {
      pickFile: () => desktop.pickFile(),
      openExternal: url => desktop.openExternal(url),
    })
    const onDisconnect = transport.onDisconnect?.bind(transport)
    const onReconnect = transport.onReconnect?.bind(transport)
    if (onDisconnect) ctx.effect(() => onDisconnect(() => {
      connected.value = false
      status.pending = false
      status.error = onReconnect ? 'Connection lost. Waiting to reconnect…' : 'Connection closed.'
    }))
    if (onReconnect) ctx.effect(() => onReconnect(() => {
      connected.value = true
      status.error = undefined
      status.pending = true
    }))
    ctx.use(Rpc, transport)
    ctx.use(UiPluginLoader, {
      onDisconnect,
      onReconnect,
      onReady() {
        status.pending = false
        status.error = undefined
      },
      onError(error) {
        status.pending = false
        status.error = error instanceof Error ? error.message : String(error)
      },
    })
    ctx.effect(() => {
      const app = createApp(Bootstrap, { ctx, ...contributions, connected, status })
      app.use(router).component('SadSlot', SadSlot).mount('#app')
      return () => app.unmount()
    })
  },
})

const browser = new Context().use(Browser)
window.addEventListener('pagehide', event => {
  if (!event.persisted) void browser.dispose()
})
try {
  await browser
} catch (error) {
  console.error('Failed to start Satori WebUI:', error)
  const target = document.querySelector('#app')
  if (target) target.textContent = error instanceof Error ? error.message : String(error)
}

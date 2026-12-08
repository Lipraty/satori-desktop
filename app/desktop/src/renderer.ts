import Core from '@satoriapp/core'
import ElectronRenderer from '@satoriapp/electron/renderer'
import { IM_STATUS_ROUTE, parseImStatus } from '@satoriapp/protocol'
import Workbench from '@satoriapp/ui'
import { Context, defineComponent } from 'cordis'

const FilePicker = defineComponent({
  name: 'sad:file-picker',
  inject: ['native', 'workbench'],
  apply(ctx) {
    ctx.effect(() => ctx.workbench.register({
      id: 'pick-file',
      label: 'Choose a file',
      run: () => ctx.native.pickFile(),
    }))
  },
})

const Renderer = defineComponent({
  name: 'sad:renderer',
  async apply(ctx) {
    const bridge = window.sadDesktop
    await ctx.use(ElectronRenderer, bridge)
    await ctx.use(Core, {
      async status() {
        return parseImStatus(await bridge.call(IM_STATUS_ROUTE))
      },
    })
    await ctx.use(Workbench, '#app')
    await ctx.use(FilePicker)
  },
})

const renderer = new Context().use(Renderer)
window.addEventListener('pagehide', () => { void renderer.dispose() }, { once: true })
try {
  await renderer
} catch (error) {
  console.error('Failed to start the SAD workbench:', error)
  const target = document.querySelector('#app')
  if (target)
    target.textContent = error instanceof Error ? error.message : String(error)
}

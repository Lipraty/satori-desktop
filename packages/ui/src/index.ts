import type {} from '@satoriapp/core'
import { defineComponent } from 'cordis'
import { createApp, shallowReactive } from 'vue'
import WorkbenchView from './Workbench.vue'

export interface WorkbenchAction {
  readonly id: string
  readonly label: string
  run(): Promise<string | null>
}

export interface WorkbenchActions {
  register(action: WorkbenchAction): () => void
}

declare module 'cordis' {
  interface Context {
    workbench: WorkbenchActions
  }
}

export default defineComponent({
  name: 'sad:workbench',
  inject: ['core'],
  apply(ctx, target: string) {
    const actions = shallowReactive(new Map<string, WorkbenchAction>())
    ctx.provide('workbench', {
      register(action) {
        if (actions.has(action.id))
          throw new Error(`Workbench action already registered: ${action.id}`)
        actions.set(action.id, action)
        return () => { actions.delete(action.id) }
      },
    })
    ctx.effect(() => {
      const app = createApp(WorkbenchView, { actions, readStatus: () => ctx.core.status() })
      app.mount(target)
      return () => app.unmount()
    })
  },
})

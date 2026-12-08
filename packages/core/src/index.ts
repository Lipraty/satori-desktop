import { defineComponent } from 'cordis'
import type { Context } from 'cordis'
import type { ImStatus, SadClient } from '@satoriapp/protocol'

export interface Core {
  status(): Promise<ImStatus>
}

declare module 'cordis' {
  interface Context {
    core: Core
  }
}

export default defineComponent({
  name: 'sad:core',
  apply(ctx: Context, client: SadClient) {
    ctx.provide('core', client)
  },
})

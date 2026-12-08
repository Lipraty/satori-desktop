import type {} from '@satoriapp/electron/main'
import type {} from '@satoriapp/im'
import { defineComponent } from 'cordis'
import type { Context } from 'cordis'
import { IM_STATUS_ROUTE } from '@satoriapp/protocol'

export default defineComponent({
  name: 'sad:server-ipc',
  inject: ['desktop:ipc', 'im'],
  apply(ctx: Context) {
    return ctx.desktop.ipc.register({
      [IM_STATUS_ROUTE]: () => ctx.im.status(),
    })
  },
})

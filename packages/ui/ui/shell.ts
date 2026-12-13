import { defineComponent } from 'cordis'
import type {} from '@satoriapp/ui'
import App from './shell/App.vue'

export default defineComponent({
  name: 'sad:shell-ui',
  inject: ['slot'],
  apply(ctx) {
    ctx.slot({ name: 'application-shell', id: 'default', component: App })
  },
})

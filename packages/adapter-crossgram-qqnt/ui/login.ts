import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui'
import { defineComponent } from 'cordis'
import QqntLogin from './components/QqntLogin.vue'

export default defineComponent({
  name: 'sad:qqnt-login-ui',
  inject: ['rpc', 'slot'],
  apply(ctx) {
    ctx.slot({ name: 'network-account', id: '@satoriapp/adapter-crossgram-qqnt', component: QqntLogin })
  },
})

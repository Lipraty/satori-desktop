import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui'
import { defineComponent } from 'cordis'
import QqntFace from './components/QqntFace.vue'
import QqntForward from './components/QqntForward.vue'
import QqntLogin from './components/QqntLogin.vue'

export default defineComponent({
  name: 'sad:qqnt-ui',
  inject: ['rpc', 'slot', 'element'],
  apply(ctx) {
    ctx.element('qqnt:face', QqntFace, ({ name }) => typeof name === 'string' && name ? name : '[Emoji]')
    ctx.element('qqnt:forward', QqntForward, () => '[Forwarded messages]')
    ctx.slot({ name: 'network-account', id: '@satoriapp/adapter-crossgram-qqnt', component: QqntLogin })
  },
})

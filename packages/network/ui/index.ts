import type {} from '../shared/protocol.ts'
import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui'
import { defineComponent } from 'cordis'
import Network from './editor/Network.vue'

export default defineComponent({
  name: 'sad:network-ui',
  inject: ['rpc', 'page'],
  apply(ctx) {
    ctx.page({ path: '/network', title: 'Network', icon: 'Desktop', order: 3, layout: 'custom', component: Network })
  },
})

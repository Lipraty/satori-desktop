import type {} from '../../shared/protocol.ts'
import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui'
import { defineComponent } from 'cordis'
import AdapterList from './AdapterList.vue'

export default defineComponent({
  name: 'sad:network-ui',
  inject: ['rpc', 'page'],
  apply(ctx) {
    ctx.page({ id: 'network', path: '/network', title: 'Network', icon: 'Desktop', order: 3, component: AdapterList })
  },
})

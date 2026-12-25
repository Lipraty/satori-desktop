import type {} from '../../shared/protocol.ts'
import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui'
import { IconPlugConnectedSettings24Filled, IconPlugConnectedSettings24Regular } from '@iconify-prerendered/vue-fluent'
import { defineComponent } from 'cordis'
import AdapterList from './AdapterList.vue'

export default defineComponent({
  name: 'sad:network-ui',
  inject: ['rpc', 'page'],
  apply(ctx) {
    ctx.page({
      id: 'network', path: '/network', title: 'Network', order: 3, layout: 'custom', component: AdapterList,
      icon: IconPlugConnectedSettings24Regular, activeIcon: IconPlugConnectedSettings24Filled,
    })
  },
})

import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui'
import type {} from '../shared/protocol.ts'
import { IconPerson24Filled, IconPerson24Regular } from '@iconify-prerendered/vue-fluent'
import { defineComponent } from 'cordis'
import Person from './pages/Person.vue'

export default defineComponent({
  name: 'sad:person-ui',
  inject: ['rpc', 'page'],
  apply(ctx) {
    ctx.page({
      path: '/person', title: 'Person', order: 2, layout: 'custom', component: Person,
      icon: IconPerson24Regular, activeIcon: IconPerson24Filled,
    })
  },
})

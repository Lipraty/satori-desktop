import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui'
import type {} from '../shared/protocol.ts'
import { defineComponent } from 'cordis'
import Person from './pages/Person.vue'

export default defineComponent({
  name: 'sad:person-ui',
  inject: ['rpc', 'page'],
  apply(ctx) {
    ctx.page({ path: '/person', title: 'Person', icon: 'Person', order: 2, layout: 'custom', component: Person })
  },
})

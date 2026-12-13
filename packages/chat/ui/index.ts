import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui'
import type {} from '../shared/protocol.ts'
import { defineComponent } from 'cordis'
import Chat from './pages/Chat.vue'

export default defineComponent({
  name: 'sad:chat-ui',
  inject: ['rpc', 'page'],
  apply(ctx) {
    ctx.page({ id: 'chat', path: '/', title: 'Message', icon: 'Chat', order: 1, layout: 'custom', component: Chat })
  },
})

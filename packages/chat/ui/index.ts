import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui'
import type {} from '../shared/protocol.ts'
import { IconChatSparkle24Filled, IconChatSparkle24Regular } from '@iconify-prerendered/vue-fluent'
import { defineComponent } from 'cordis'
import ConversationData from './components/ConversationData.vue'
import Chat from './pages/Chat.vue'

export default defineComponent({
  name: 'sad:chat-ui',
  inject: ['rpc', 'page', 'slot'],
  apply(ctx) {
    ctx.page({
      id: 'chat', path: '/', title: 'Message', order: 1, layout: 'custom', component: Chat,
      icon: IconChatSparkle24Regular, activeIcon: IconChatSparkle24Filled,
    })
    ctx.slot({ name: 'settings.storage', component: ConversationData })
  },
})

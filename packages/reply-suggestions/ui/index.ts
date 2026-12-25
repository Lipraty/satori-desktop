import type { ChannelTarget } from '@satoriapp/chat/shared'
import type { Universal } from '@satoriapp/protocol'
import { Button, useContext } from '@satoriapp/ui'
import { defineComponent } from 'cordis'
import { computed, defineComponent as defineVueComponent, h, ref, shallowRef, watch, type PropType } from 'vue'
import { labels, replyDeadline, type Suggestions } from '../shared/protocol.ts'

const ReplySuggestions = defineVueComponent({
  name: 'ReplySuggestions',
  props: {
    conversation: { type: Object as PropType<ChannelTarget>, required: true },
    messages: { type: Array as PropType<readonly Universal.Message[]>, required: true },
    hasNewer: Boolean,
    disabled: Boolean,
    insert: { type: Function as PropType<(text: string) => void>, required: true },
  },
  setup(props) {
    const { rpc } = useContext()
    const result = shallowRef<Suggestions | 'loading' | 'failed'>()
    const retry = ref(0)
    let cancelCurrent: (() => void) | undefined
    const latest = computed(() => {
      if (props.hasNewer || props.disabled) return
      return props.messages.at(-1)
    })

    watch([
      () => props.conversation.conversation_id, () => latest.value?.seq, () => latest.value?.updatedAt,
      () => latest.value?.user?.id ?? latest.value?.member?.user?.id,
      () => latest.value?.createdAt ?? latest.value?.timestamp, () => latest.value?.content, retry,
    ], async (_, __, cleanup) => {
      result.value = undefined
      const message = latest.value
      if (!message) return
      const { platform, self_id, channel_id } = props.conversation
      const sender = message.user?.id ?? message.member?.user?.id
      const expires = replyDeadline(self_id, sender, message.createdAt ?? message.timestamp)
      if (!expires) return
      result.value = 'loading'
      const call = rpc.call('reply-suggestions.generate', { platform, self_id, channel_id, seq: message.seq })
      let active = true
      function cancel() {
        if (!active) return
        active = false
        clearTimeout(timer)
        call.cancel()
        result.value = undefined
        cancelCurrent = undefined
      }
      const timer = setTimeout(cancel, expires - Date.now() + 1)
      cancelCurrent = cancel
      cleanup(cancel)
      try {
        const replies = await call
        if (active && Date.now() <= expires) result.value = replies
      } catch {
        if (active && Date.now() <= expires) result.value = 'failed'
      }
    }, { immediate: true })

    function choose(text: string) {
      const message = latest.value
      if (!message || !replyDeadline(props.conversation.self_id,
        message.user?.id ?? message.member?.user?.id, message.createdAt ?? message.timestamp)) return
      props.insert(text)
      cancelCurrent?.()
    }

    return () => {
      const replies = result.value
      if (!replies) return
      const button = { type: 'button', variant: 'outline', size: 'sm' } as const
      return h('div', {
        class: 'mb-2 flex min-w-0 items-center gap-1.5', role: 'group', 'aria-label': 'Suggested replies',
      }, replies === 'loading' ? [
        h('span', { class: 'px-2 text-xs text-muted-foreground', role: 'status' }, 'Suggesting replies…'),
        h(Button, { ...button, onClick: () => cancelCurrent?.() }, () => 'Cancel'),
      ] : replies === 'failed' ? [
        h(Button, { ...button, onClick: () => retry.value++ }, () => 'Retry reply suggestions'),
      ] : labels.map(label => h(Button, {
        ...button, key: label, class: 'min-w-0 shrink justify-start bg-card', title: replies[label],
        onClick: () => choose(replies[label]),
      }, () => [
        h('span', { class: 'text-xs font-semibold text-primary dark:text-chart-1' }, label),
        h('span', { class: 'truncate' }, replies[label]),
      ])))
    }
  },
})

export default defineComponent({
  name: 'sad:reply-suggestions-ui',
  inject: ['rpc', 'slot'],
  apply(ctx) {
    ctx.slot({ name: 'input-top', component: ReplySuggestions })
  },
})

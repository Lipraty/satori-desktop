import { computed, getCurrentScope, ref, type Ref } from 'vue'
import { useIM, type IM } from './useIM.ts'
import { useChatChannels } from './useChatChannels.ts'
import { useChatDrafts } from './useChatDrafts.ts'
import { useChatTimeline } from './useChatTimeline.ts'

export interface ChatSessionContext {
  im: IM
  actionError: Ref<string>
  isDisposed(): boolean
}

export function useChatSession() {
  const scope = getCurrentScope()
  const actionError = ref('')
  const context: ChatSessionContext = { im: useIM(), actionError, isDisposed: () => scope?.active === false }
  const { channelError, ...channels } = useChatChannels(context)
  const { selectedId, selected, currentStatus } = channels
  const ready = () => !!selected.value && currentStatus.value === 'ready'
  const target = () => selected.value?.resource
  const { revealLatest, ...timeline } = useChatTimeline(context, selectedId, target, ready, channels.observing)
  const drafts = useChatDrafts(context, selectedId, target, ready, revealLatest)

  async function copyMessage(content: string) {
    actionError.value = ''
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(content)
      } else {
        const field = document.createElement('textarea')
        field.value = content
        field.readOnly = true
        field.style.position = 'fixed'
        field.style.opacity = '0'
        document.body.appendChild(field)
        try {
          field.select()
          if (!document.execCommand('copy')) throw new Error('Could not copy message.')
        } finally {
          field.remove()
        }
      }
    } catch (cause) {
      if (!context.isDisposed()) actionError.value = String(cause)
    }
  }

  return { ...channels, ...timeline, ...drafts, copyMessage,
    error: computed(() => channelError.value || actionError.value) }
}

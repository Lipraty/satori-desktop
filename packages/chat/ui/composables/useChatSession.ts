import type { Rpc } from '@satoriapp/rpc'
import { computed, getCurrentScope, onScopeDispose, ref, type Ref } from 'vue'
import { useChatChannels } from './useChatChannels.ts'
import { useChatDrafts } from './useChatDrafts.ts'
import { useChatTimeline } from './useChatTimeline.ts'

export interface ChatSessionContext {
  rpc: Rpc
  actionError: Ref<string>
  isDisposed(): boolean
}

export function useChatSession(rpc: Rpc) {
  const scope = getCurrentScope()
  const actionError = ref('')
  const context: ChatSessionContext = { rpc, actionError, isDisposed: () => scope?.active === false }
  const { channelError, ...channels } = useChatChannels(context)
  const { selectedId, selected, currentStatus } = channels
  const ready = () => !!selected.value && currentStatus.value === 'ready'
  const { receivePreview, receiveCreated, receiveUpdated, receiveDeleted, sendOutgoing, ...timeline } =
    useChatTimeline(context, selectedId, ready)
  const drafts = useChatDrafts(context, selectedId, selected, ready, sendOutgoing)

  const subscriptions = [
    rpc.on('message-preview', ({ conversation_id, message }) => receivePreview(conversation_id, message)),
    rpc.on('message-created', ({ conversation_id, message }) => receiveCreated(conversation_id, message)),
    rpc.on('message-updated', ({ conversation_id, message }) => receiveUpdated(conversation_id, message)),
    rpc.on('message-deleted', ({ conversation_id, uid }) => receiveDeleted(conversation_id, uid)),
  ]
  onScopeDispose(() => {
    for (const unsubscribe of subscriptions) unsubscribe()
  })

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

  return { ...channels, ...timeline, ...drafts, error: computed(() => channelError.value || actionError.value), copyMessage }
}

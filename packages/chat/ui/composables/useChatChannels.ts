import { useRpc } from '@satoriapp/ui'
import { computed, ref, watch } from 'vue'
import type { ChannelSummary } from '../../shared/protocol.ts'
import type { ChatSessionContext } from './useChatSession.ts'

const emptyChannels: readonly ChannelSummary[] = []

export function useChatChannels({ rpc, actionError, isDisposed }: ChatSessionContext) {
  const { value: list, status: listStatus, error: listError } = useRpc(() => rpc.call('conversation.list', { watch: true }))
  const { value: imStatus, error: statusError } = useRpc(() => rpc.call('im.status', { watch: true }))
  const connection = computed(() => imStatus.value?.connection)
  const channels = computed(() => list.value ?? emptyChannels)
  const selectedId = ref<string>()
  const selected = computed(() => channels.value.find(channel => channel.conversation_id === selectedId.value))
  const channelError = computed(() => {
    const cause = listError.value ?? statusError.value
    return cause instanceof Error ? cause.message : cause === undefined ? '' : String(cause)
  })
  const currentStatus = computed(() => listStatus.value === 'cancelled' || listStatus.value === 'failed' || channelError.value ? 'offline' :
    selected.value?.status ?? connection.value?.status ?? 'connecting')
  const pinning = ref(new Set<string>())
  let requested: string | undefined

  function selectChannel(id: string) {
    // Opening a direct channel may return before the new projection arrives.
    requested = channels.value.some(channel => channel.conversation_id === id) ? undefined : id
    if (!requested) selectedId.value = id
  }

  watch(list, next => {
    if (!next) return
    if (requested && next.some(channel => channel.conversation_id === requested)) {
      selectedId.value = requested
      requested = undefined
    } else if (!next.some(channel => channel.conversation_id === selectedId.value)) {
      selectedId.value = (next.find(channel => channel.status === 'ready') ?? next[0])?.conversation_id
    }
  }, { immediate: true, flush: 'sync' })

  async function pinChannel(channel: ChannelSummary) {
    if (pinning.value.has(channel.conversation_id)) return
    pinning.value.add(channel.conversation_id)
    actionError.value = ''
    try {
      await rpc.call('conversation.pin', { conversation_id: channel.conversation_id, pinned: !channel.pinned })
    } catch (cause) {
      if (!isDisposed()) actionError.value = String(cause)
    } finally {
      pinning.value.delete(channel.conversation_id)
    }
  }

  return { connection, channels, selectedId, selected, currentStatus, channelError, pinning, pinChannel, selectChannel }
}

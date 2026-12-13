import { useRpc } from '@satoriapp/ui'
import { computed, ref, shallowRef, watch } from 'vue'
import type { ChannelSummary, ConnectionStatus } from '../../shared/protocol.ts'
import type { ChatSessionContext } from './useChatSession.ts'

const emptyChannels: readonly ChannelSummary[] = []

export function useChatChannels({ rpc, actionError, isDisposed }: ChatSessionContext) {
  const { value: list, status: listStatus, error: listError } = useRpc(() => rpc.call('conversation.list', { watch: true }))
  const query = shallowRef({ watch: true })
  const { value: logins, status: loginStatus, error: loginFailure } = useRpc(() => rpc.call('login.list', query.value))
  const accountError = computed(() => {
    const cause = loginFailure.value
    if (cause !== undefined) return cause instanceof Error ? cause.message : String(cause)
    return loginStatus.value === 'cancelled' ? 'Host connection lost.' : ''
  })
  const connection = computed(() => {
    if (!logins.value || !list.value) return
    const login = logins.value.find(item => item.status === 1)
      ?? logins.value.find(item => item.status === 2 || item.status === 4) ?? logins.value[0]
    let status: ConnectionStatus = list.value.length ? 'offline' : 'unconfigured'
    if (login?.status === 1) status = 'ready'
    else if (login?.status === 2 || login?.status === 4) status = 'connecting'
    else if (login) status = 'offline'
    const account = login?.platform && login.user
      ? { id: login.user.id, name: login.user.name || login.user.id, platform: login.platform } : undefined
    return { status, ...(account && { account }) }
  })
  const channels = computed(() => list.value ?? emptyChannels)
  const selectedId = ref<string>()
  const selected = computed(() => channels.value.find(channel => channel.conversation_id === selectedId.value))
  const channelError = computed(() => {
    const cause = listError.value ?? loginFailure.value
    return cause instanceof Error ? cause.message : cause === undefined ? '' : String(cause)
  })
  const currentStatus = computed<ConnectionStatus>(() =>
    listStatus.value === 'cancelled' || listStatus.value === 'failed' ||
    loginStatus.value === 'cancelled' || loginStatus.value === 'failed' || channelError.value ? 'offline' :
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

  return { connection, channels, selectedId, selected, currentStatus, channelError, pinning, pinChannel, selectChannel,
    logins, accountError, retryAccounts: () => { query.value = { watch: true } } }
}

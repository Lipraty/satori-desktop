import { useRpc } from '@satoriapp/ui'
import { Universal } from '@satoriapp/protocol'
import { computed, ref, shallowRef, watch } from 'vue'
import { conversationKey, displayName, type ChannelTarget, type ConversationTarget, type ConnectionStatus } from '../../shared/protocol.ts'
import type { ChatSessionContext } from './useChatSession.ts'
import { useLogins } from './useLogins.ts'

interface ChannelView<T> extends ChannelTarget {
  resource: T
  self_name: string
  name: string
  avatar?: string
}

export function present<T extends ConversationTarget & Partial<Pick<Universal.Conversation, 'message'>>>(resource: T): ChannelView<T> {
  const { login, channel, user, message } = resource
  const guild = resource.guild ?? message?.guild
  const peer = channel.type === 1 && user?.id !== login.user?.id ? user : undefined
  const title = channel.name !== channel.id && channel.name !== peer?.id ? channel.name : undefined
  return {
    resource,
    conversation_id: conversationKey(login, channel), channel_id: channel.id,
    platform: login.platform!, self_id: login.user!.id, self_name: displayName(login.user!),
    name: peer?.nick || (peer?.name !== peer?.id && peer?.name) || (guild?.id === channel.id && guild.name)
      || title || guild?.name || peer?.id || channel.id,
    avatar: channel.type === 1 ? peer?.avatar : guild?.avatar,
  }
}

export function useChatChannels({ im, actionError, isDisposed }: ChatSessionContext) {
  const { value: list, status: listStatus, error: listError } = useRpc(im.getConversationList)
  const { loginList, loginStatus, loginFailure, logins, loginError, retry } = useLogins(im)
  const connection = computed(() => {
    if (!loginList.value || !list.value) return
    const { data } = loginList.value
    const login = data.find(item => item.status === Universal.Status.ONLINE)
      ?? data.find(item => item.status === Universal.Status.CONNECT || item.status === Universal.Status.RECONNECT) ?? data[0]
    let status: ConnectionStatus = list.value.data.length ? 'offline' : 'unconfigured'
    if (login?.status === Universal.Status.ONLINE) status = 'ready'
    else if (login?.status === Universal.Status.CONNECT || login?.status === Universal.Status.RECONNECT) status = 'connecting'
    else if (login) status = 'offline'
    return { status, account: login }
  })
  const channels = computed<ChannelView<Universal.Conversation>[]>(previous => list.value?.data.map(present) ?? previous ?? [])
  const selectedId = ref<string>()
  const directTarget = shallowRef<ConversationTarget>()
  const direct = computed(() => directTarget.value && present(directTarget.value))
  const selected = computed(() => channels.value.find(channel => channel.conversation_id === selectedId.value)
    ?? (direct.value?.conversation_id === selectedId.value ? direct.value : undefined))
  const selectedLogin = computed(() => {
    const target = selected.value
    return target && logins.value?.find(login => login.platform === target.platform && login.user!.id === target.self_id)
  })
  const observing = computed(() => listStatus.value === 'active' && loginStatus.value === 'active' ? selectedLogin.value?.sn : undefined)
  const canDelete = computed(() => currentStatus.value === 'ready' && !!selectedLogin.value?.features.includes('message.delete'))
  const channelError = computed(() => {
    const cause = listError.value ?? loginFailure.value
    return cause instanceof Error ? cause.message : cause === undefined ? '' : String(cause)
  })
  const currentStatus = computed<ConnectionStatus>(() => {
    if (listStatus.value === 'cancelled' || listStatus.value === 'failed' ||
        loginStatus.value === 'cancelled' || loginStatus.value === 'failed' || channelError.value) return 'offline'
    if (!selected.value) return connection.value?.status ?? 'connecting'
    const status = selectedLogin.value?.status
    return status === Universal.Status.ONLINE ? 'ready' : status === Universal.Status.CONNECT || status === Universal.Status.RECONNECT || !logins.value ? 'connecting' : 'offline'
  })
  const updating = ref(new Set<string>())

  function selectChannel(id: string) {
    selectedId.value = id
    directTarget.value = undefined
  }

  function selectDirect(target: ConversationTarget) {
    directTarget.value = target
    const id = direct.value!.conversation_id
    if (channels.value.some(channel => channel.conversation_id === id)) directTarget.value = undefined
    selectedId.value = id
  }

  watch([channels, logins], ([next, accounts]) => {
    const current = direct.value
    if (current && (next.some(channel => channel.conversation_id === current.conversation_id) ||
        accounts && !accounts.some(login => login.platform === current.platform && login.user!.id === current.self_id))) directTarget.value = undefined
    if (selected.value) return
    selectedId.value = next[0]?.conversation_id
  }, { immediate: true, flush: 'sync' })

  async function updateChannel({ resource, conversation_id }: ChannelView<Universal.Conversation>,
    update: Partial<Pick<Universal.Conversation, 'pinned' | 'hidden'>>) {
    if (updating.value.has(conversation_id)) return
    updating.value.add(conversation_id)
    actionError.value = ''
    try {
      await im.login(resource.login).updateConversation(resource.channel.id, update)
    } catch (cause) {
      if (!isDisposed()) actionError.value = String(cause)
    } finally {
      updating.value.delete(conversation_id)
    }
  }

  return { connection, channels, selectedId, selected, currentStatus, canDelete, channelError, updating, updateChannel, selectChannel, selectDirect,
    observing, logins, accountError: loginError, retryAccounts: retry }
}

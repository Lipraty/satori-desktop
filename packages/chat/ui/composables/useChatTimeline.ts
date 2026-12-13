import type { ChatMessage, MessageCreateParams, PendingChatMessage } from '../../shared/protocol.ts'
import { computed, nextTick, onScopeDispose, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import type { ChatSessionContext } from './useChatSession.ts'

export type TimelineMessage = ChatMessage | (PendingChatMessage & { error?: string })

interface Outgoing {
  conversationId: string
  selfId: string
  held: Map<string, ChatMessage>
  changes: Map<string, ChatMessage | undefined>
}

function atBottom(list: HTMLDivElement) {
  return list.scrollHeight - list.scrollTop - list.clientHeight <= 4
}

export function useChatTimeline({ rpc, actionError, isDisposed }: ChatSessionContext,
  selectedId: Ref<string | undefined>, ready: () => boolean) {
  const messages = ref<ChatMessage[]>([])
  const temporary = shallowReactive(new Map<string, readonly (PendingChatMessage & { error?: string })[]>())
  const timeline = computed<readonly TimelineMessage[]>(() => {
    const rows = messages.value
    const local = selectedId.value ? temporary.get(selectedId.value) : undefined
    if (!local?.length) return rows
    const merged: TimelineMessage[] = []
    let index = 0
    for (const row of rows) {
      while (index < local.length && local[index].created_at <= row.created_at) merged.push(local[index++])
      merged.push(row)
    }
    while (index < local.length) merged.push(local[index++])
    return merged
  })
  const messageList = shallowRef<HTMLDivElement | null>(null)
  const olderCursor = ref<string | null>(null)
  const loading = ref(false)
  const deleting = ref(new Set<string>())
  const headError = ref('')
  const olderError = ref('')
  const historyError = computed(() => headError.value || olderError.value)
  const hasMore = computed(() => olderCursor.value !== null || !!headError.value)
  const readThrough = new Map<string, bigint>()
  let loaded = false
  let loadedOlder = false
  let gap: { through: bigint, resume: string | null } | undefined
  let refreshPending = false
  let pageRequest: Map<string, ChatMessage | undefined> | undefined
  const deleted = new Set<string>()
  let outgoing: Outgoing | undefined
  let releaseSend: (() => void) | undefined
  onScopeDispose(() => releaseSend?.())

  function position(rows: readonly ChatMessage[], seq: bigint) {
    let start = 0
    let end = rows.length
    while (start < end) {
      const mid = (start + end) >>> 1
      if (BigInt(rows[mid].seq) < seq) start = mid + 1
      else end = mid
    }
    return start
  }

  function upsert(message: ChatMessage) {
    const rows = messages.value
    const index = position(rows, BigInt(message.seq))
    const known = rows[index]
    if (known?.uid === message.uid) {
      if ((known.updated_at ?? 0) > (message.updated_at ?? 0)) return
      rows[index] = message
    } else {
      rows.splice(index, 0, message)
    }
  }

  function hold(conversationId: string, message: ChatMessage) {
    const attempt = outgoing
    if (attempt?.conversationId !== conversationId || attempt.selfId !== message.user.id) return false
    const seq = BigInt(message.seq)
    if (conversationId === selectedId.value && messages.value[position(messages.value, seq)]?.uid === message.uid) return false
    // Without a platform ID on the pending value, don't guess which own echo belongs
    // to this send. Hold new candidates until confirmation supplies their identities.
    attempt.held.set(message.uid, message)
    return true
  }

  function remove(uid: string) {
    deleted.add(uid)
    pageRequest?.set(uid, undefined)
    const index = messages.value.findIndex(message => message.uid === uid)
    if (index !== -1) messages.value.splice(index, 1)
  }

  function markLatestRead(conversation_id: string) {
    if (isDisposed() || conversation_id !== selectedId.value) return
    const latest = messages.value.at(-1)
    if (!latest) return
    const seq = BigInt(latest.seq)
    const previous = readThrough.get(conversation_id)
    if (previous !== undefined && previous >= seq) return
    readThrough.set(conversation_id, seq)
    void rpc.call('message.read', { conversation_id, seq: latest.seq }).catch((cause: unknown) => {
      if (readThrough.get(conversation_id) === seq) readThrough.delete(conversation_id)
      if (!isDisposed() && conversation_id === selectedId.value) actionError.value = String(cause)
    })
  }

  function onScroll() {
    if (selectedId.value && messageList.value && atBottom(messageList.value)) markLatestRead(selectedId.value)
  }

  function followBottom(conversation_id: string, force = false) {
    const list = messageList.value
    if (!list || !force && !atBottom(list)) return
    const rows = messages.value
    void nextTick(() => {
      if (isDisposed() || rows !== messages.value || list !== messageList.value) return
      list.scrollTop = list.scrollHeight
      markLatestRead(conversation_id)
    })
  }

  function receiveCreated(conversation_id: string, message: ChatMessage) {
    if (conversation_id === selectedId.value) {
      if (deleted.has(message.uid) || message.dead) return
      pageRequest?.set(message.uid, message)
    }
    if (hold(conversation_id, message) || conversation_id !== selectedId.value) return
    followBottom(conversation_id)
    upsert(message)
  }

  function receiveUpdated(conversation_id: string, message: ChatMessage) {
    if (message.dead) return receiveDeleted(conversation_id, message.uid)
    if (outgoing?.conversationId === conversation_id) outgoing.changes.set(message.uid, message)
    if (conversation_id !== selectedId.value || deleted.has(message.uid)) return
    pageRequest?.set(message.uid, message)
    const index = messages.value.findIndex(row => row.uid === message.uid)
    if (index >= 0) messages.value[index] = message
  }

  function receiveDeleted(conversation_id: string, uid: string) {
    if (outgoing?.conversationId === conversation_id) outgoing.changes.set(uid, undefined)
    if (conversation_id === selectedId.value) remove(uid)
  }

  async function sendOutgoing(params: MessageCreateParams, selfId: string, submitted: () => void) {
    const { conversation_id } = params
    const attempt: Outgoing = {
      conversationId: conversation_id, selfId, held: new Map(), changes: new Map(),
    }
    outgoing = attempt
    let pending: PendingChatMessage | undefined
    let error: string | undefined
    try {
      const call = rpc.call('message.create', params)
      releaseSend = call.observe(value => {
        if (isDisposed()) return
        if ('pending_id' in value) {
          pending = value
          if (conversation_id === selectedId.value) followBottom(conversation_id, true)
          temporary.set(conversation_id, [...(temporary.get(conversation_id) ?? []), value])
          submitted()
        } else if (!attempt.held.has(value.uid)) {
          attempt.held.set(value.uid, value)
        }
      })
      const confirmed = await call
      if (!attempt.held.has(confirmed.uid)) attempt.held.set(confirmed.uid, confirmed)
    } catch (cause) {
      if (!pending) throw cause
      error = cause instanceof Error ? cause.message : String(cause)
    } finally {
      releaseSend?.()
      releaseSend = undefined
      outgoing = undefined
      if (!isDisposed()) {
        if (conversation_id === selectedId.value) {
          for (const [uid, message] of attempt.held) {
            const current = attempt.changes.has(uid) ? attempt.changes.get(uid) : message
            if (current) receiveCreated(conversation_id, current)
          }
        }
        if (pending) {
          const submittedMessage = pending
          const local = temporary.get(conversation_id)!
          const remaining = error === undefined ? local.filter(row => row !== submittedMessage)
            : local.map(row => row === submittedMessage ? { ...row, error } : row)
          if (remaining.length) temporary.set(conversation_id, remaining)
          else temporary.delete(conversation_id)
        }
      }
    }
  }

  async function loadPage(conversation_id: string, mode: 'head' | 'older') {
    if (pageRequest) {
      if (mode === 'head') refreshPending = true
      return
    }
    const touched = pageRequest = new Map<string, ChatMessage | undefined>()
    const cursor = mode === 'older' ? olderCursor.value ?? undefined : undefined
    const newest = mode === 'head' && loaded ? messages.value.at(-1)?.seq : undefined
    const issue = mode === 'head' ? headError : olderError
    loading.value = true
    issue.value = ''
    try {
      const { data, next, error } = await rpc.call('message.list', { conversation_id, next: cursor })
      if (isDisposed() || pageRequest !== touched) return
      const list = messageList.value
      const height = list?.scrollHeight ?? 0
      const scrollTop = list?.scrollTop ?? 0
      const follow = !loaded || (list && atBottom(list))
      const rows = messages.value
      const page = touched.size || deleted.size || outgoing?.conversationId === conversation_id ? data.flatMap(message => {
        const current = touched.has(message.uid) ? touched.get(message.uid) : message
        return current && !current.dead && !deleted.has(current.uid) &&
          (mode === 'older' || !hold(conversation_id, current)) ? [current] : []
      }) : data
      if (page.length && (!rows.length || BigInt(page.at(-1)!.seq) < BigInt(rows[0].seq))) rows.unshift(...page)
      else for (const message of page) upsert(message)

      // A reconnect can miss more than a page. Follow the new cursor until
      // it overlaps our old window, then continue where the user left off.
      const start = data.length ? BigInt(data[0].seq) : undefined
      if (!gap && newest && next !== null && start !== undefined && start > BigInt(newest)) {
        gap = { through: BigInt(newest), resume: olderCursor.value }
      }
      if (gap) {
        if (next !== null && (start === undefined || start > gap.through)) {
          olderCursor.value = next
        } else {
          olderCursor.value = gap.resume
          gap = undefined
        }
      } else if (mode === 'older') {
        olderCursor.value = next
        loadedOlder = true
      } else if (!loadedOlder && !error) {
        const oldest = rows[0]?.seq
        if (!oldest || start === undefined || BigInt(oldest) >= start) olderCursor.value = next
      }
      if (mode === 'head' && !loadedOlder) {
        // A retry can target the specific gap instead of downloading the newest page again.
        olderError.value = error && next ? error : ''
        if (olderError.value) olderCursor.value = next
      }
      issue.value = mode === 'head' && !loadedOlder && olderError.value ? '' : error ?? ''
      loaded = true
      if (list) void nextTick(() => {
        if (isDisposed() || rows !== messages.value || list !== messageList.value) return
        if (mode === 'older') list.scrollTop = scrollTop + list.scrollHeight - height
        else if (follow) { list.scrollTop = list.scrollHeight; markLatestRead(conversation_id) }
      })
    } catch (cause) {
      if (!isDisposed() && pageRequest === touched) issue.value = String(cause)
    } finally {
      if (!isDisposed() && pageRequest === touched) {
        pageRequest = undefined
        loading.value = false
        if (refreshPending) {
          refreshPending = false
          void loadPage(conversation_id, 'head')
        }
      }
    }
  }

  function loadOlder() {
    if (selectedId.value && hasMore.value) void loadPage(selectedId.value, headError.value ? 'head' : 'older')
  }

  watch([selectedId, ready], ([id, ready], [previousId]) => {
    if (id === previousId) {
      if (id && ready) void loadPage(id, 'head')
      return
    }
    messages.value = []
    deleted.clear()
    olderCursor.value = null
    loaded = loadedOlder = refreshPending = false
    gap = undefined
    pageRequest = undefined
    loading.value = false
    actionError.value = headError.value = olderError.value = ''
    if (id) void loadPage(id, 'head')
  }, { immediate: true, flush: 'sync' })

  async function deleteMessage(message: ChatMessage, local: boolean) {
    const conversation_id = selectedId.value
    if (!conversation_id || deleting.value.has(message.uid)) return
    deleting.value.add(message.uid)
    actionError.value = ''
    try {
      await rpc.call(local ? 'message.hide' : 'message.delete', { conversation_id, message_id: message.id })
      if (!isDisposed()) receiveDeleted(conversation_id, message.uid)
    } catch (cause) {
      if (!isDisposed() && conversation_id === selectedId.value) actionError.value = String(cause)
    } finally {
      deleting.value.delete(message.uid)
    }
  }

  return { messages: timeline, messageList, hasMore, loading, deleting, historyError, onScroll, loadOlder, deleteMessage,
    receiveCreated, receiveUpdated, receiveDeleted, sendOutgoing }
}

import type { ChatMessage, MessageCreateParams, PendingChatMessage } from '../../shared/protocol.ts'
import { computed, nextTick, onScopeDispose, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import type { ChatSessionContext } from './useChatSession.ts'

export type TimelineMessage = ChatMessage | (PendingChatMessage & { error?: string })

interface Outgoing {
  conversationId: string
  selfId: string
  messages: Map<string, { candidate?: ChatMessage, changed?: ChatMessage | null }>
  overflow: boolean
}

interface PageRequest {
  changes?: Map<string, ChatMessage | undefined>
  cancel?: () => void
}

const windowLimit = 200
const pageLimit = 50
const pendingLimit = 100

function atBottom(list: HTMLDivElement) {
  return list.scrollHeight - list.scrollTop - list.clientHeight <= 4
}

export function useChatTimeline({ rpc, actionError, isDisposed }: ChatSessionContext,
  selectedId: Ref<string | undefined>, ready: () => boolean) {
  const messages = ref<ChatMessage[]>([])
  const newerCursor = ref<string | null>(null)
  const temporary = shallowReactive(new Map<string, { conversation: string, message: PendingChatMessage & { error?: string } }>())
  // Channel writes are serial. Only the visible tail can have an incoming preview.
  const incoming = shallowRef<PendingChatMessage>()
  const pendingRows = computed(() => {
    const rows = [...temporary.values()].filter(item => item.conversation === selectedId.value).map(item => item.message)
    if (incoming.value && newerCursor.value === null) rows.push(incoming.value)
    return rows
  })
  const timeline = computed<readonly TimelineMessage[]>(() => {
    const rows = messages.value
    const local = pendingRows.value
    if (!local.length) return rows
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
  const newerError = ref('')
  const historyError = computed(() => headError.value || olderError.value || newerError.value)
  const hasMore = computed(() => olderCursor.value !== null || !!headError.value || !!olderError.value)
  const hasNewer = computed(() => newerCursor.value !== null)
  let readThrough: bigint | undefined
  const pendingReads = new Map<string, string>()
  let loaded = false
  let loadedOlder = false
  let gap: { through: bigint, resume: string | null } | undefined
  let refreshPending = false
  let pageRequest: PageRequest | undefined
  let outgoing: Outgoing | undefined
  let releaseSend: (() => void) | undefined
  onScopeDispose(() => {
    pageRequest?.cancel?.()
    releaseSend?.()
  })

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

  function touchPage(uid: string, message: ChatMessage | undefined) {
    const request = pageRequest
    if (!request?.changes) return
    const changes = request.changes
    if (!changes.has(uid) && changes.size >= windowLimit) {
      request.changes = undefined
      return
    }
    changes.set(uid, message)
  }

  function recordOutgoing(attempt: Outgoing, uid: string, message: ChatMessage | undefined, change = false) {
    let row = attempt.messages.get(uid)
    if (!row) {
      if (attempt.messages.size >= windowLimit) {
        attempt.overflow = true
        attempt.messages.delete(attempt.messages.keys().next().value!)
      }
      attempt.messages.set(uid, row = {})
    }
    if (change) row.changed = message ?? null
    else row.candidate = message
  }

  function discardGap() {
    if (!gap) return false
    const rows = messages.value
    const boundary = position(rows, gap.through + 1n)
    if (!boundary) return false
    rows.splice(boundary)
    olderCursor.value = gap.resume
    gap = undefined
    return true
  }

  function trimWindow(keep: 'older' | 'newer') {
    const rows = messages.value
    if (rows.length <= windowLimit) return
    if (discardGap() || keep === 'older') {
      rows.splice(windowLimit)
      newerCursor.value = rows.at(-1)?.seq ?? null
    } else {
      rows.splice(0, rows.length - windowLimit)
      olderCursor.value = rows[0]?.seq ?? null
    }
  }

  function hold(conversationId: string, message: ChatMessage) {
    const attempt = outgoing
    if (attempt?.conversationId !== conversationId || attempt.selfId !== message.user.id) return false
    const seq = BigInt(message.seq)
    if (conversationId === selectedId.value && messages.value[position(messages.value, seq)]?.uid === message.uid) return false
    // Without a platform ID on the pending value, don't guess which own echo belongs
    // to this send. Hold new candidates until confirmation supplies their identities.
    recordOutgoing(attempt, message.uid, message)
    return true
  }

  function remove(uid: string) {
    touchPage(uid, undefined)
    const index = messages.value.findIndex(message => message.uid === uid)
    if (index !== -1) messages.value.splice(index, 1)
  }

  // Keep just the highest requested watermark while this channel's write is pending.
  async function markLatestRead(conversation_id: string) {
    if (isDisposed() || conversation_id !== selectedId.value || gap) return
    const latest = messages.value.at(-1)
    if (!latest) return
    const seq = BigInt(latest.seq)
    if (readThrough !== undefined && readThrough >= seq) return
    const pending = pendingReads.get(conversation_id)
    if (pending && BigInt(pending) >= seq) return
    pendingReads.set(conversation_id, latest.seq)
    if (pending) return
    try {
      let target = latest.seq
      while (!isDisposed()) {
        await rpc.call('message.read', { conversation_id, seq: target })
        if (conversation_id === selectedId.value) readThrough = BigInt(target)
        const next = pendingReads.get(conversation_id)!
        if (next === target) break
        target = next
      }
    } catch (cause) {
      if (!isDisposed() && conversation_id === selectedId.value) actionError.value = String(cause)
    } finally {
      pendingReads.delete(conversation_id)
    }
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

  function receivePreview(conversation_id: string, message?: PendingChatMessage) {
    if (conversation_id !== selectedId.value) return
    if (message) {
      if (newerCursor.value !== null || gap) return
      followBottom(conversation_id)
    }
    incoming.value = message
  }

  function receiveCreated(conversation_id: string, message: ChatMessage) {
    if (conversation_id === selectedId.value && incoming.value?.pending_id === message.id) incoming.value = undefined
    if (message.dead) return receiveDeleted(conversation_id, message.uid)
    if (conversation_id === selectedId.value) touchPage(message.uid, message)
    if (hold(conversation_id, message) || conversation_id !== selectedId.value) return
    const rows = messages.value
    const first = rows[0]
    const last = rows.at(-1)
    const seq = BigInt(message.seq)
    if (first && olderCursor.value !== null && seq < BigInt(first.seq)) return
    if (last && seq > BigInt(last.seq)) {
      if (newerCursor.value !== null) return
      if (rows.length >= windowLimit && messageList.value && !atBottom(messageList.value)) {
        discardGap()
        newerCursor.value = rows.at(-1)?.seq ?? last.seq
        return
      }
    }
    followBottom(conversation_id)
    upsert(message)
    trimWindow('newer')
  }

  function receiveUpdated(conversation_id: string, message: ChatMessage) {
    if (message.dead) return receiveDeleted(conversation_id, message.uid)
    if (outgoing?.conversationId === conversation_id) recordOutgoing(outgoing, message.uid, message, true)
    if (conversation_id !== selectedId.value) return
    touchPage(message.uid, message)
    const index = messages.value.findIndex(row => row.uid === message.uid)
    if (index >= 0) messages.value[index] = message
  }

  function receiveDeleted(conversation_id: string, uid: string) {
    if (outgoing?.conversationId === conversation_id) recordOutgoing(outgoing, uid, undefined, true)
    if (conversation_id === selectedId.value) remove(uid)
  }

  async function sendOutgoing(params: MessageCreateParams, selfId: string, submitted: () => void) {
    const { conversation_id } = params
    if (temporary.size >= pendingLimit) throw new Error('Dismiss failed messages before sending more.')
    const attempt: Outgoing = {
      conversationId: conversation_id, selfId, messages: new Map(), overflow: false,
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
          if (conversation_id === selectedId.value) {
            if (hasNewer.value || gap) openHead(conversation_id)
            followBottom(conversation_id, true)
          }
          temporary.set(value.pending_id, { conversation: conversation_id, message: value })
          submitted()
        } else if (!attempt.messages.get(value.uid)?.candidate) {
          recordOutgoing(attempt, value.uid, value)
        }
      })
      const confirmed = await call
      if (!attempt.messages.get(confirmed.uid)?.candidate) recordOutgoing(attempt, confirmed.uid, confirmed)
    } catch (cause) {
      if (!pending) throw cause
      error = cause instanceof Error ? cause.message : String(cause)
    } finally {
      releaseSend?.()
      releaseSend = undefined
      outgoing = undefined
      if (!isDisposed()) {
        if (conversation_id === selectedId.value) {
          for (const { candidate, changed } of attempt.messages.values()) {
            const current = changed === undefined ? candidate : changed
            if (candidate && current) receiveCreated(conversation_id, current)
          }
        }
        if (pending) {
          if (error === undefined) temporary.delete(pending.pending_id)
          else temporary.set(pending.pending_id, { conversation: conversation_id, message: { ...pending, error } })
        }
        if (attempt.overflow && conversation_id === selectedId.value) void loadPage(conversation_id, 'head')
      }
    }
  }

  function dismissPending(pendingId: string) {
    if (temporary.get(pendingId)?.message.error !== undefined) temporary.delete(pendingId)
  }

  async function loadPage(conversation_id: string, mode: 'head' | 'older' | 'newer') {
    if (pageRequest) {
      if (mode === 'head') refreshPending = true
      return
    }
    const touched: PageRequest = pageRequest = { changes: new Map() }
    const cursor = mode === 'older' ? olderCursor.value ?? undefined : mode === 'newer' ? newerCursor.value ?? undefined : undefined
    const newest = mode === 'head' && loaded ? messages.value.at(-1)?.seq : undefined
    const issue = mode === 'head' ? headError : mode === 'older' ? olderError : newerError
    loading.value = true
    issue.value = ''
    try {
      const call = rpc.call('message.list', {
        conversation_id, next: cursor, limit: pageLimit, ...(mode === 'newer' && { direction: 'after' as const }),
      })
      touched.cancel = () => call.cancel()
      const { data, next, error } = await call
      if (isDisposed() || pageRequest !== touched) return
      const changes = touched.changes
      if (!changes) {
        pageRequest = undefined
        loading.value = false
        void loadPage(conversation_id, mode)
        return
      }
      const list = messageList.value
      const follow = !loaded || (list && atBottom(list))
      const anchor = list && [...list.querySelectorAll<HTMLElement>('.message-row')]
        .find(row => row.getBoundingClientRect().bottom > list.getBoundingClientRect().top)
      const anchorTop = anchor?.getBoundingClientRect().top
      const rows = messages.value
      const page = data.flatMap(message => {
        const current = changes.has(message.uid) ? changes.get(message.uid) : message
        return current && !current.dead && (mode === 'older' || !hold(conversation_id, current)) ? [current] : []
      })
      const additions = page.reduce((count, message) =>
        count + Number(rows[position(rows, BigInt(message.seq))]?.uid !== message.uid), 0)
      if (mode === 'head' && loaded && rows.length && (newerCursor.value !== null || additions > windowLimit - rows.length)) {
        if (page.some(message => BigInt(message.seq) > BigInt(rows.at(-1)!.seq))) {
          discardGap()
          newerCursor.value = rows.at(-1)?.seq ?? newerCursor.value
        }
        issue.value = error ?? ''
        return
      }
      if (mode === 'head' && loaded && !error) {
        const first = data.length ? BigInt(data[0].seq) : undefined
        const present = new Set(page.map(message => message.uid))
        for (let index = rows.length - 1; index >= 0; index--) {
          const row = rows[index]
          if ((first === undefined || BigInt(row.seq) >= first) && !present.has(row.uid) && !changes.has(row.uid)) {
            rows.splice(index, 1)
          }
        }
      }
      if (page.length && (!rows.length || BigInt(page.at(-1)!.seq) < BigInt(rows[0].seq))) rows.unshift(...page)
      else for (const message of page) upsert(message)

      // A reconnect can miss more than a page. Follow the new cursor until
      // it overlaps our old window, then continue where the user left off.
      const start = data.length ? BigInt(data[0].seq) : undefined
      if (mode === 'head' && !gap && newest && next !== null && start !== undefined && start > BigInt(newest)) {
        incoming.value = undefined
        gap = { through: BigInt(newest), resume: olderCursor.value }
      }
      if (mode === 'newer') {
        newerCursor.value = next ?? (error ? cursor ?? null : null)
        if (next === null && !error) {
          for (const message of changes.values()) {
            if (message && !message.dead && (!cursor || BigInt(message.seq) > BigInt(cursor)) &&
                !hold(conversation_id, message)) upsert(message)
          }
        }
      } else if (gap) {
        if (error) {
          olderCursor.value = next ?? cursor ?? olderCursor.value
        } else if (next !== null && (start === undefined || start > gap.through)) {
          olderCursor.value = next
        } else {
          olderCursor.value = gap.resume
          gap = undefined
        }
      } else if (mode === 'older') {
        olderCursor.value = next ?? (error ? cursor ?? null : null)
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
      trimWindow(mode === 'older' ? 'older' : 'newer')
      if (list) void nextTick(() => {
        if (isDisposed() || rows !== messages.value || list !== messageList.value) return
        if (mode !== 'older' && follow) {
          list.scrollTop = list.scrollHeight
          markLatestRead(conversation_id)
        } else {
          if (anchor?.isConnected && anchorTop !== undefined) list.scrollTop += anchor.getBoundingClientRect().top - anchorTop
          if (atBottom(list)) markLatestRead(conversation_id)
        }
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

  function loadNewer() {
    if (selectedId.value && hasNewer.value) void loadPage(selectedId.value, gap ? 'older' : 'newer')
  }

  function openHead(id?: string) {
    incoming.value = undefined
    messages.value = []
    olderCursor.value = newerCursor.value = null
    readThrough = undefined
    loaded = loadedOlder = refreshPending = false
    gap = undefined
    const previousPage = pageRequest
    pageRequest = undefined
    previousPage?.cancel?.()
    loading.value = false
    actionError.value = headError.value = olderError.value = newerError.value = ''
    if (id) void loadPage(id, 'head')
  }

  watch([selectedId, ready], ([id, ready], [previousId]) => {
    if (id !== previousId) return openHead(id)
    incoming.value = undefined
    if (id && ready) void loadPage(id, 'head')
    else if (!ready && pageRequest) {
      pageRequest.cancel?.()
      pageRequest = undefined
      loading.value = refreshPending = false
    }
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

  return { messages: timeline, messageList, hasMore, hasNewer, loading, deleting, historyError, onScroll, loadOlder, loadNewer,
    deleteMessage, dismissPending, receivePreview, receiveCreated, receiveUpdated, receiveDeleted, sendOutgoing }
}

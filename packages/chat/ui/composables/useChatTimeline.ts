import type { Universal } from '@satoriapp/protocol'
import { useContext, useTheme } from '@satoriapp/ui'
import { computed, nextTick, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import { messageKey, sameMessage, type ConversationTarget, type MessageEvent } from '../../shared/protocol.ts'
import type { ChatSessionContext } from './useChatSession.ts'

const windowLimit = 200
const pageLimit = 50

type Mode = 'head' | 'before' | 'after' | 'around'
interface Page {
  cancel(): void
  changes: MessageEvent[]
}

function compare(a: Universal.Message, b: Universal.Message) {
  const x = BigInt(a.seq), y = BigInt(b.seq)
  return x < y ? -1 : x > y ? 1 : 0
}

// Edits may be partial. An id can be reused after deletion; two known UIDs distinguish lifetimes.
function apply(rows: Universal.Message[], { type, message }: MessageEvent, older?: string, newer?: string) {
  const index = rows.findIndex(row => sameMessage(row, message))
  const current = rows[index]
  if (type === 'message-deleted') {
    if (current) rows.splice(index, 1)
  } else if (current) {
    rows[index] = { ...current, ...message }
  } else if (type === 'message-created') {
    if (older !== undefined && BigInt(message.seq) < BigInt(older)) return
    if (newer !== undefined && BigInt(message.seq) > BigInt(newer)) return
    rows.push(message)
  }
}

export function useChatTimeline({ im, actionError, isDisposed }: ChatSessionContext,
  selectedId: Ref<string | undefined>, target: () => ConversationTarget | undefined,
  ready: () => boolean, observing: Ref<number | undefined>) {
  const messages = shallowRef<Universal.Message[]>([])
  const older = ref<string>()
  const newer = ref<string>()
  const historyError = ref('')
  const retry = shallowRef<() => void>()
  const deleting = ref(new Set<string>())
  const request = shallowRef<Page>()
  const subscribed = ref(false)
  const loading = computed(() => !!request.value || !!selectedId.value && !subscribed.value && !historyError.value)
  const hasMore = computed(() => older.value !== undefined || !!retry.value)
  const hasNewer = computed(() => newer.value !== undefined)
  const gaps = computed(() => {
    const result = new Set<string>()
    const rows = messages.value
    for (let i = 1; i < rows.length; i++) {
      if (rows[i - 1].syncFlag & 2 || rows[i].syncFlag & 1) result.add(messageKey(rows[i]))
    }
    return result
  })

  const messageList = shallowRef<HTMLDivElement | null>(null)
  const floatingRegion = shallowRef<HTMLElement | null>(null)
  const { reducedMotion } = useTheme()
  let follow = true
  let rememberedTop = 0
  let anchor: { node: HTMLElement, offset: number } | undefined
  let position: string | undefined
  let read: string | undefined
  let frame = 0

  function visibleBottom(list: HTMLElement) {
    return floatingRegion.value?.getBoundingClientRect().top ?? list.getBoundingClientRect().bottom
  }

  function markRead() {
    const list = messageList.value
    const address = target()
    if (!list?.clientHeight || !address || !subscribed.value || document.hidden || !document.hasFocus()) return
    const bottom = visibleBottom(list), top = list.getBoundingClientRect().top
    const nodes = list.querySelectorAll<HTMLElement>('[data-message-seq]')
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i]
      const box = node.getBoundingClientRect()
      if (box.bottom > bottom || box.bottom <= top) continue
      const seq = node.dataset.messageSeq!
      if (BigInt(seq) <= BigInt(read ?? -1) || BigInt(seq) <= BigInt(address.channel.read ?? -1)) return
      const id = selectedId.value
      read = seq
      im.login(address.login).readMessage(address.channel.id, seq).catch(error => {
        if (isDisposed() || selectedId.value !== id || read !== seq) return
        read = undefined
        actionError.value = String(error)
      })
      return
    }
  }

  function scheduleRead() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(markRead)
  }

  function remember(list: HTMLDivElement) {
    rememberedTop = list.scrollTop
    follow = !hasNewer.value && list.scrollHeight - rememberedTop - list.clientHeight <= 4
    const top = list.getBoundingClientRect().top
    anchor = undefined
    if (!follow) {
      for (const node of list.querySelectorAll<HTMLElement>('[data-scroll-anchor]')) {
        const box = node.getBoundingClientRect()
        if (box.bottom <= top) continue
        anchor = { node, offset: box.top - top }
        break
      }
    }
    scheduleRead()
  }

  function onScroll() {
    const list = messageList.value
    // A scroll from restore() can arrive after the next frame has already grown the composer.
    if (list?.clientHeight && list.scrollTop !== rememberedTop) remember(list)
  }

  function restore() {
    const list = messageList.value
    if (!list?.clientHeight) return
    if (position !== undefined && subscribed.value) return reveal(position)
    if (follow) list.scrollTop = list.scrollHeight
    else if (anchor && list.contains(anchor.node)) {
      list.scrollTop += anchor.node.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset
    }
    remember(list)
  }

  function reveal(seq: string) {
    const list = messageList.value
    // The Info tab keeps the timeline mounted but gives it no layout until it is shown.
    if (!list?.clientHeight) {
      position = seq
      return
    }
    position = undefined
    const bubble = list.querySelector<HTMLElement>(`[data-message-seq="${seq}"] [data-scroll-anchor]`)
    if (!bubble) return
    const top = list.getBoundingClientRect().top
    const box = bubble.getBoundingClientRect()
    const space = visibleBottom(list) - top
    list.scrollTop += box.top - top - Math.max(0, (space - box.height) / 2)
    remember(list)
    bubble.focus({ preventScroll: true })
    if (!reducedMotion.value) {
      bubble.animate([{ outline: '2px solid var(--primary)' }, { outline: '2px solid transparent' }], { duration: 1100, easing: 'ease-out' })
    }
  }

  watch([messageList, floatingRegion], ([list], _, cleanup) => {
    if (!list) return
    const observer = new ResizeObserver(restore)
    observer.observe(list)
    for (const child of list.children) observer.observe(child)
    cleanup(() => observer.disconnect())
  }, { flush: 'post' })
  window.addEventListener('focus', scheduleRead)
  document.addEventListener('visibilitychange', scheduleRead)
  onScopeDispose(() => {
    window.removeEventListener('focus', scheduleRead)
    document.removeEventListener('visibilitychange', scheduleRead)
    cancelAnimationFrame(frame)
  })

  function commit(rows: Universal.Message[], changes: MessageEvent[], keepOlder: boolean) {
    for (const event of changes) apply(rows, event, older.value, newer.value)
    if (changes.length) rows.sort(compare)
    if (rows.length > windowLimit) {
      rows.splice(keepOlder ? windowLimit : 0, rows.length - windowLimit)
      if (keepOlder) newer.value = rows.at(-1)!.seq
      else older.value = rows[0].seq
    }
    messages.value = rows
  }

  function receive(events: MessageEvent[]) {
    const previous = messages.value.at(-1)
    request.value?.changes.push(...events)
    commit(messages.value.slice(), events, !follow)
    const latest = messages.value.at(-1)
    void nextTick(() => {
      restore()
      // Only a live append at the bottom, never history, a reconnect or an edit.
      if (!follow || request.value || reducedMotion.value || !latest || latest !== messages.value.at(-1)) return
      if (previous && compare(previous, latest) >= 0) return
      const list = messageList.value
      if (!list?.clientHeight) return
      const bubble = list.querySelector<HTMLElement>(`[data-message-seq="${latest.seq}"] [data-scroll-anchor]`)
      if (bubble) bubble.animate([{ opacity: .3, scale: .975 }, { opacity: 1, scale: 1 }], {
        duration: 240, easing: getComputedStyle(bubble).getPropertyValue('--ease-smooth'),
      })
    })
  }

  function cancelPage() {
    request.value?.cancel()
    request.value = undefined
  }

  async function load(mode: Mode, cursor?: string, reconnect = false) {
    const address = target()
    if (!address || !subscribed.value || request.value) return
    historyError.value = ''
    retry.value = undefined
    const call = im.login(address.login).getMessageList(address.channel.id, cursor, mode === 'head' ? 'before' : mode,
      reconnect ? Math.max(pageLimit, messages.value.length) : pageLimit, 'asc')
    const page: Page = { changes: [], cancel: () => call.cancel() }
    request.value = page
    try {
      const { data, next, prev } = await call
      if (request.value !== page) return
      if (mode === 'around' && !reconnect && !data.some(row => row.seq === cursor)) {
        actionError.value = 'Original message unavailable.'
        return
      }
      if (mode === 'before' || mode === 'after') {
        const retained = messages.value.filter(row => !data.some(item => sameMessage(row, item)))
        if (mode === 'before') {
          data.push(...retained)
          older.value = next
          follow = false
        } else {
          data.unshift(...retained)
          newer.value = next
        }
      } else {
        older.value = next
        newer.value = prev
        if (mode === 'head') follow = true
      }
      // The stream is independent of pagination. A late response must not undo an edit or deletion.
      commit(data, page.changes, mode === 'before')
      await nextTick()
      if (request.value !== page) return
      if (mode === 'around' && !reconnect) reveal(cursor!)
      else restore()
    } catch (cause) {
      if (request.value !== page) return
      historyError.value = String(cause)
      retry.value = () => void load(mode, cursor, reconnect)
    } finally {
      if (request.value === page) request.value = undefined
    }
  }

  function loadOlder() {
    if (retry.value) retry.value()
    else if (older.value !== undefined) void load('before', older.value)
  }

  function loadNewer() {
    if (newer.value !== undefined) void load('after', newer.value)
  }

  function showLatest() {
    cancelPage()
    position = undefined
    void load('head')
  }

  function locate(seq: string) {
    if (!/^\d+$/.test(seq)) {
      actionError.value = 'Enter a decimal message position.'
      return
    }
    actionError.value = ''
    if (!subscribed.value) {
      position = seq
      return
    }
    cancelPage()
    const row = messages.value.find(item => item.seq === seq)
    if (row && !gaps.value.has(messageKey(row))) void nextTick(() => reveal(seq))
    else void load('around', seq)
  }

  watch(selectedId, () => {
    cancelPage()
    messages.value = []
    deleting.value = new Set()
    historyError.value = actionError.value = ''
    position = older.value = newer.value = read = undefined
    anchor = undefined
    retry.value = undefined
    follow = true
    subscribed.value = false
  }, { flush: 'sync' })

  const revision = ref(0)
  onScopeDispose(useContext().rpc.on('config.rebuildWindows', () => { revision.value++ }))
  watch([selectedId, observing, revision], ([id, sn], _, cleanup) => {
    const address = target()
    if (!id || !address || sn === undefined) return
    const call = im.login(address.login).watchMessages(address.channel.id)
    const off = call.observe(batch => {
      if (!batch) return
      if (!subscribed.value) {
        subscribed.value = true
        if (position !== undefined) void load('around', position)
        else if (!follow && messages.value.length) {
          const middle = messages.value[Math.floor(messages.value.length / 2)]
          void load('around', middle.seq, true)
        } else void load('head', undefined, true)
        position = undefined
      }
      if (batch.length) receive(batch)
    }, error => {
      subscribed.value = false
      historyError.value = String(error)
      retry.value = () => revision.value++
    })
    cleanup(() => {
      off()
      subscribed.value = false
      cancelPage()
    })
  }, { immediate: true })

  watch(ready, online => {
    if (online && subscribed.value && !request.value && follow) void load('head', undefined, true)
  })

  async function deleteMessage(message: Universal.Message) {
    const id = selectedId.value, address = target()
    const key = messageKey(message)
    const pending = deleting.value
    if (!id || !address || message.id === undefined || pending.has(key)) return
    pending.add(key)
    actionError.value = ''
    try {
      await im.login(address.login).deleteMessage(address.channel.id, message.id)
      if (!isDisposed() && selectedId.value === id) receive([{ type: 'message-deleted', message }])
    } catch (cause) {
      if (!isDisposed() && selectedId.value === id) actionError.value = String(cause)
    } finally {
      pending.delete(key)
    }
  }

  return { messages, gaps, messageList, floatingRegion, deleting, loading, historyError, hasMore, hasNewer, loadOlder, loadNewer,
    showLatest, locate, onScroll, deleteMessage,
    revealLatest() {
      if (hasNewer.value) showLatest()
      else {
        follow = true
        void nextTick(restore)
      }
    } }
}

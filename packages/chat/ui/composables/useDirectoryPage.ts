import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import type { Universal } from '@satoriapp/protocol'

type PageCall<T> = PromiseLike<Universal.List<T>> & { cancel(): void }

export function useDirectoryPage<T>(scope: () => string | undefined, request: (next?: string) => PageCall<T>, keyOf: (value: T) => string | undefined) {
  const items = shallowRef<readonly T[]>([])
  const loading = ref(false)
  const error = ref('')
  const next = ref<string>()
  const hasMore = computed(() => next.value !== undefined)
  const seen = new Set<string>()
  const cursors = new Set<string>()
  let pending: PageCall<T> | undefined
  let loaded = false

  async function load() {
    if (scope() === undefined || pending || loaded && next.value === undefined) return
    error.value = ''
    loading.value = true
    const call = pending = request(next.value)
    try {
      const page = await call
      if (pending !== call) return
      if (page.next !== undefined && cursors.has(page.next)) throw new Error('Directory pagination did not advance.')
      const additions = page.data.filter(item => {
        const key = keyOf(item)
        if (key === undefined || seen.has(key)) return false
        seen.add(key)
        return true
      })
      if (additions.length) items.value = items.value.length ? [...items.value, ...additions] : additions
      next.value = page.next
      if (page.next !== undefined) cursors.add(page.next)
      loaded = true
    } catch (cause) {
      if (pending === call) error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (pending === call) {
        pending = undefined
        loading.value = false
      }
    }
  }

  function cancel() {
    const previous = pending
    pending = undefined
    previous?.cancel()
  }

  watch(scope, id => {
    cancel()
    items.value = []
    next.value = undefined
    loading.value = loaded = false
    error.value = ''
    seen.clear()
    cursors.clear()
    if (id !== undefined) void load()
  }, { immediate: true, flush: 'sync' })
  onScopeDispose(cancel)

  return { items, loading, error, hasMore, load }
}

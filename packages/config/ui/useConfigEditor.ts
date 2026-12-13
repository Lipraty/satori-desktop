import { computed, getCurrentScope, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import type { ConfigMutationResult, ConfigTreeSnapshot } from '../shared/protocol.ts'
import { emptyConfig, indexEntries, sameDraft, type ConfigDraft, type IsolateDraft } from './editor.ts'
import type { Rpc } from '@satoriapp/rpc'
import { useContext, useRpc } from '@satoriapp/ui'

export function useConfigTree() {
  const { rpc } = useContext()
  const revision = ref(0)
  const feed = useRpc(() => {
    revision.value
    return rpc.call('config.snapshot', { watch: true })
  })
  const editor = useConfigEditor(rpc, feed)
  return { rpc, retry: () => revision.value++, ...editor, config: editor.drafts('config') }
}

export function useConfigEditor(rpc: Rpc, { value: snapshot, error }: {
  value: Readonly<Ref<ConfigTreeSnapshot | undefined>>
  error: Readonly<Ref<unknown>>
}) {
  const snapshotError = computed(() => error.value instanceof Error ? error.value.message : String(error.value ?? ''))
  const mutationError = shallowRef<{ id?: string, message: string }>()
  const busy = ref(false)
  const selectedId = ref('')
  const scope = getCurrentScope()!
  const index = computed(() => indexEntries(snapshot.value?.entries ?? []))

  function drafts<K extends 'config' | 'isolate'>(field: K) {
    type Draft = { config: ConfigDraft, isolate: IsolateDraft }[K]
    const values = shallowReactive(new Map<string, Draft>())
    const dirty = computed(() => {
      const ids = new Set<string>()
      for (const [id, value] of values) {
        if (!sameDraft(value, index.value.byId.get(id)?.[field] ?? emptyConfig)) ids.add(id)
      }
      return ids
    })
    let previous = index.value.byId
    watch(index, ({ byId }) => {
      if (!snapshot.value) return // A reconnect temporarily clears the read.
      for (const id of values.keys()) {
        const entry = byId.get(id)
        if (!entry || entry.name !== previous.get(id)?.name) values.delete(id)
      }
      previous = byId
    }, { flush: 'sync' })
    function update(id: string, value: Draft) {
      values.set(id, value)
      clearError(id)
    }
    function discard(id: string) {
      values.delete(id)
      clearError(id)
    }
    function save(id: string) {
      const value = values.get(id)
      if (!value || !dirty.value.has(id)) return
      void mutate(id, () => rpc.call('config.update', { id, [field]: value }), () => {
        if (values.get(id) === value) values.delete(id)
      })
    }
    return { values, dirty, update, discard, save }
  }

  async function mutate(id: string | undefined, action: () => Promise<ConfigMutationResult>, onSuccess?: () => void) {
    if (!scope.active || busy.value || !snapshot.value || snapshotError.value) return
    busy.value = true
    mutationError.value = undefined
    try {
      const result = await action()
      if (!scope.active) return
      if (!result.ok) {
        const { message, path } = result.error
        mutationError.value = { id, message: path?.length ? `${path.join('.')}: ${message}` : message }
        return
      }
      onSuccess?.()
    } catch (error) {
      if (scope.active) mutationError.value = { id, message: error instanceof Error ? error.message : String(error) }
    } finally {
      busy.value = false
    }
  }

  function clearError(id: string) {
    if (mutationError.value?.id === id) mutationError.value = undefined
  }

  function toggle(id: string, enabled: boolean) {
    void mutate(id, () => rpc.call('config.update', { id, disabled: !enabled }))
  }

  function remove(id: string) {
    void mutate(id, () => rpc.call('config.remove', { id }))
  }

  return { snapshot, snapshotError, mutationError, busy, selectedId, index, mutate, toggle, remove, drafts }
}

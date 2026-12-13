import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import type { ConfigMutationResult, ConfigTreeSnapshot } from '../shared/protocol.ts'
import { emptyConfig, indexEntries, sameDraft, type ConfigDraft } from './editor.ts'
import type { ConfigTreeActions } from './index.ts'

export function useConfigEditor(source: ConfigTreeActions, { value: snapshot, error }: {
  value: Readonly<Ref<ConfigTreeSnapshot | undefined>>
  error: Readonly<Ref<unknown>>
}) {
  const snapshotError = computed(() => error.value instanceof Error ? error.value.message : String(error.value ?? ''))
  const mutationError = shallowRef<{ id?: string, message: string }>()
  const busy = ref(false)
  const selectedId = ref('')
  const configDrafts = shallowReactive(new Map<string, ConfigDraft>())
  let disposed = false
  onScopeDispose(() => { disposed = true })

  const index = computed(() => indexEntries(snapshot.value?.entries ?? []))
  const dirtyConfig = computed(() => {
    const ids = new Set<string>()
    for (const [id, config] of configDrafts)
      if (!sameDraft(config, index.value.byId.get(id)?.config ?? emptyConfig)) ids.add(id)
    return ids
  })
  let currentEntries = index.value.byId
  watch(index, ({ byId }) => {
    // A reconnect can temporarily clear the read while the editor is still mounted.
    if (!snapshot.value) return
    for (const id of configDrafts.keys()) {
      const entry = byId.get(id)
      if (!entry || entry.name !== currentEntries.get(id)?.name) configDrafts.delete(id)
    }
    currentEntries = byId
  }, { flush: 'sync' })
  async function mutate(id: string | undefined, action: () => Promise<ConfigMutationResult>, onSuccess?: (next: ConfigTreeSnapshot) => void) {
    if (disposed || busy.value || !snapshot.value || snapshotError.value) return
    busy.value = true
    mutationError.value = undefined
    try {
      const result = await action()
      if (disposed) return
      if (!result.ok) {
        const { message, path } = result.error
        mutationError.value = { id, message: path?.length ? `${path.join('.')}: ${message}` : message }
        return
      }
      // The watch is authoritative; a late mutation ack must not replace it.
      onSuccess?.(result.snapshot)
    } catch (error) {
      if (!disposed) mutationError.value = { id, message: error instanceof Error ? error.message : String(error) }
    } finally {
      busy.value = false
    }
  }

  function clearError(id: string) {
    if (mutationError.value?.id === id) mutationError.value = undefined
  }

  function toggle(id: string, enabled: boolean) {
    void mutate(id, () => source.update({ id, disabled: !enabled }))
  }

  function remove(id: string) {
    void mutate(id, () => source.remove(id))
  }

  function updateConfig(id: string, value: ConfigDraft) {
    configDrafts.set(id, value)
    clearError(id)
  }

  function discardConfig(id: string) {
    configDrafts.delete(id)
    clearError(id)
  }

  function saveConfig(id: string) {
    const config = configDrafts.get(id)
    if (config && dirtyConfig.value.has(id)) void mutate(id, () => source.update({ id, config }), () => configDrafts.delete(id))
  }

  return { snapshot, snapshotError, mutationError, busy, selectedId, configDrafts, index, dirtyConfig,
    mutate, clearError, toggle, remove, updateConfig, discardConfig, saveConfig }
}

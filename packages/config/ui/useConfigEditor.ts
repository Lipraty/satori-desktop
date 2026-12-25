import { computed, getCurrentScope, ref, shallowReactive, shallowRef } from 'vue'
import type { ConfigMutationResult, ConfigTreeEntry } from '../shared/protocol.ts'
import { emptyConfig, indexEntries, sameDraft, type ConfigDraft, type IsolateDraft } from './editor.ts'
import { useContext, useRpc } from '@satoriapp/ui'

type DraftState<T> = { readonly base: string, readonly original: unknown, readonly value: T }

export function useConfigTree() {
  const { rpc } = useContext()
  const revision = ref(0)
  const { value: snapshot, error } = useRpc(() => {
    revision.value
    return rpc.call('config.snapshot', { watch: true })
  })
  const snapshotError = computed(() => error.value instanceof Error ? error.value.message : String(error.value ?? ''))
  const saveError = computed(() => snapshot.value?.saveError)
  const mutationError = shallowRef<{ id?: string, message: string }>()
  const savedId = ref('')
  const busy = ref(false)
  const scope = getCurrentScope()!
  const index = computed(() => indexEntries(snapshot.value?.entries ?? []))

  function drafts<K extends 'config' | 'isolate'>(field: K) {
    type Draft = { config: ConfigDraft, isolate: IsolateDraft }[K]
    const values = shallowReactive(new Map<string, DraftState<Draft>>())
    function update(entry: ConfigTreeEntry, value: Draft) {
      const { id } = entry
      const draft = values.get(id)
      const base = draft?.base ?? entry.base
      const original = draft?.original ?? entry[field] ?? emptyConfig
      if (index.value.byId.get(id)?.base === base && sameDraft(value, original)) {
        values.delete(id)
      } else {
        values.set(id, { base, original, value })
      }
      clearError(id)
    }
    return { values, update }
  }

  const config = drafts('config')
  const isolate = drafts('isolate')

  function discard(id: string) {
    config.values.delete(id)
    isolate.values.delete(id)
    clearError(id)
  }

  function save(id: string) {
    const settings = config.values.get(id)
    const services = isolate.values.get(id)
    const base = settings?.base ?? services?.base
    if (!base || busy.value || !snapshot.value || snapshotError.value || saveError.value) return
    const current = index.value.byId.get(id)?.base
    if (settings && current !== settings.base || services && current !== services.base) {
      mutationError.value = { id, message: 'The declaration changed since you started editing. Your draft is kept. Review the changes or cancel the draft before editing again.' }
      return
    }
    void mutate(id, () => rpc.call('config.update', { id, base, config: settings?.value, isolate: services?.value }), () => {
      if (config.values.get(id) === settings) config.values.delete(id)
      if (isolate.values.get(id) === services) isolate.values.delete(id)
      savedId.value = id
    })
  }

  async function mutate(id: string | undefined, action: () => Promise<ConfigMutationResult>, onSuccess?: () => void) {
    if (!scope.active || busy.value || !snapshot.value || snapshotError.value) return
    busy.value = true
    mutationError.value = undefined
    savedId.value = ''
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
    if (savedId.value === id) savedId.value = ''
  }

  function create(name: string, isGroup: boolean, parent: string | undefined, onSuccess: (id: string) => void) {
    // For local creation, supply the ID so another client's edits cannot change the selection.
    const id = `${isGroup ? 'group' : 'plugin'}-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`
    return mutate(undefined, () => rpc.call('config.create', { name, id, parent, disabled: !isGroup }), () => onSuccess(id))
  }

  function toggle({ id, base }: ConfigTreeEntry, enabled: boolean) {
    void mutate(id, () => rpc.call('config.update', { id, base, disabled: !enabled }))
  }

  function remove(id: string) {
    void mutate(id, () => rpc.call('config.remove', { id }), () => discard(id))
  }

  return { rpc, retry: () => { revision.value++ }, snapshot, snapshotError, saveError, mutationError, savedId, busy, index, mutate, create, toggle, remove, config, isolate, save, discard }
}

export type ConfigTree = ReturnType<typeof useConfigTree>

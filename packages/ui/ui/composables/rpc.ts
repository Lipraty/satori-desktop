import type { RpcCall } from '@satoriapp/rpc'
import { computed, hasInjectionContext, inject, shallowRef, watch, type InjectionKey, type Ref } from 'vue'

export type RpcStatus = RpcCall<unknown>['status']

export const rpcConnectionKey: InjectionKey<Readonly<Ref<boolean>>> = Symbol('satori:rpc-connected')

/** Observe a read-only call as reactive inputs change, until the Vue scope ends.
 * Invoke actions explicitly instead of using this automatically re-evaluated source.
 */
export function useRpc<T, Y = T>(source: () => RpcCall<T, Y>) {
  const connected = hasInjectionContext() ? inject(rpcConnectionKey, undefined) : undefined
  const state = shallowRef<{ value: T | Y | undefined, status: RpcStatus, error: unknown }>({
    value: undefined, status: 'pending', error: undefined,
  })

  watch(() => {
    if (connected?.value === false) return { ok: false as const, disconnected: true as const }
    try {
      return { ok: true as const, call: source() }
    } catch (error) {
      return { ok: false as const, error }
    }
  }, (result, _previous, onCleanup) => {
    let active = true
    let initialized = false
    let unobserve: (() => void) | undefined
    onCleanup(() => {
      active = false
      unobserve?.()
    })

    if (!result.ok) {
      state.value = {
        value: undefined, error: 'error' in result ? result.error : undefined,
        status: result.disconnected ? 'cancelled' : 'failed',
      }
      return
    }

    const call = result.call
    const dispose = call.observe((next) => {
      if (!active) return
      initialized = true
      state.value = { value: next, status: 'active', error: undefined }
    }, (cause) => {
      if (!active) return
      state.value = {
        value: initialized ? state.value.value : undefined,
        status: call.status === 'cancelled' ? 'cancelled' : 'failed', error: cause,
      }
      initialized = true
    }, () => {
      if (!active) return
      state.value = { value: initialized ? state.value.value : undefined, status: 'completed', error: undefined }
      initialized = true
    })
    unobserve = dispose
    // An immediate observation can synchronously invalidate this watcher.
    if (!active) dispose()
    else if (!initialized) state.value = { value: undefined, status: 'pending', error: undefined }
  }, { immediate: true, flush: 'sync' })

  return {
    value: computed(() => state.value.value),
    status: computed(() => state.value.status),
    error: computed(() => state.value.error),
  } as const
}

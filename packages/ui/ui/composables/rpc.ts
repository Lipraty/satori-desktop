import type { RpcCall } from '@satoriapp/rpc'
import { hasInjectionContext, inject, shallowReadonly, shallowRef, triggerRef, watch, type InjectionKey, type Ref } from 'vue'

export type RpcStatus = RpcCall<unknown>['status']

export const rpcConnectionKey: InjectionKey<Readonly<Ref<boolean>>> = Symbol('satori:rpc-connected')

/** Observe a read-only call as reactive inputs change, until the Vue scope ends.
 * Invoke actions explicitly instead of using this automatically re-evaluated source.
 */
export function useRpc<T, Y = T>(source: () => RpcCall<T, Y>) {
  const connected = hasInjectionContext() ? inject(rpcConnectionKey, undefined) : undefined
  const value = shallowRef<T | Y | undefined>(undefined)
  const status = shallowRef<RpcStatus>('pending')
  const error = shallowRef<unknown>(undefined)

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

    function initialize() {
      if (initialized) return active
      initialized = true
      value.value = undefined
      if (!active) return false
      error.value = undefined
      if (!active) return false
      status.value = 'pending'
      return active
    }

    if (!result.ok) {
      if (!initialize()) return
      if ('error' in result) error.value = result.error
      if (active) status.value = result.disconnected ? 'cancelled' : 'failed'
      return
    }

    const call = result.call
    const dispose = call.observe((next) => {
      if (!active || !initialize()) return
      status.value = 'active'
      if (!active) return
      // Deltas may mutate the same root object instead of replacing it.
      if (Object.is(value.value, next)) triggerRef(value)
      else value.value = next
    }, (cause) => {
      if (!active || !initialize()) return
      error.value = cause
      if (active) status.value = call.status === 'cancelled' ? 'cancelled' : 'failed'
    }, () => {
      if (active && initialize()) status.value = 'completed'
    })
    unobserve = dispose
    // An immediate observation can synchronously invalidate this watcher.
    if (!active) dispose()
    else initialize()
  }, { immediate: true, flush: 'sync' })

  return { value: shallowReadonly(value), status: shallowReadonly(status), error: shallowReadonly(error) } as const
}

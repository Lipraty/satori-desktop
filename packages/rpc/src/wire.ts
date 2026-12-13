import type { Delta } from '@cordisjs/muon'
import type { RpcPeer } from './rpc.ts'

function checkJson(value: unknown) {
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol'
    || typeof value === 'number' && !Number.isFinite(value)
    || value && typeof value === 'object' && 'toJSON' in value && typeof value.toJSON === 'function')
    throw new TypeError('RPC value is not JSON-compatible.')
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('RPC value is not JSON-compatible.')
  }
}

/** Encode the JSON value domain without silently accepting non-JSON values. */
export function encodeJson(value: unknown) {
  return JSON.stringify(value, function (key, next: unknown) {
    checkJson((this as Record<string, unknown>)[key])
    return next
  })
}

function copyValue(value: unknown, binary: boolean, copyBinary = true): unknown {
  if (!value || typeof value !== 'object') {
    checkJson(value)
    return typeof value === 'number' && value === 0 ? 0 : value
  }
  const parents = new Set<object>()
  let binaries: Set<ArrayBuffer> | undefined

  function copy(value: unknown): unknown {
    if (binary && value instanceof ArrayBuffer) {
      if (copyBinary || binaries?.has(value)) return value.slice(0)
      ;(binaries ??= new Set()).add(value)
      return value
    }
    checkJson(value)
    if (typeof value === 'number' && value === 0) return 0
    if (!value || typeof value !== 'object') return value
    if (parents.has(value)) throw new TypeError('Converting circular structure to JSON')
    parents.add(value)

    let result: unknown
    if (Array.isArray(value)) {
      const array: unknown[] = []
      for (let i = 0; i < value.length; i++) array.push(copy(value[i]) ?? null)
      result = array
    } else {
      const object: Record<string, unknown> = Object.create(null)
      for (const key of Object.keys(value)) {
        const member = copy((value as Record<string, unknown>)[key])
        if (member !== undefined) object[key] = member
      }
      result = Object.setPrototypeOf(object, Object.prototype)
    }
    parents.delete(value)
    return result
  }

  return copy(value)
}

export function copyOutput<T>(value: T): T {
  return copyValue(value, false) as T
}

/** Encode input once; binary paths refer to placeholders in the JSON envelope. */
export function encodeInput(route: string, payload: unknown) {
  const parents = new WeakMap<object, { owner: object, key: string }>()
  const binaries: { path: string[], data: ArrayBuffer }[] = []
  const json = JSON.stringify({ route, payload }, function (key, value: unknown) {
    const parent = parents.get(this)
    const original = (this as Record<string, unknown>)[key]
    if (!(original instanceof ArrayBuffer)) checkJson(original)
    if (value === null || typeof value !== 'object') return value
    if (value instanceof ArrayBuffer) {
      const path = [key]
      for (let next = parent; next; next = parents.get(next.owner)) path.push(next.key)
      binaries.push({ path: path.reverse(), data: value })
      return null
    }
    if (key || parent) parents.set(value, { owner: this, key })
    return value
  })
  return { json, binaries }
}

/** Fix input at call time, applying JSON semantics except to ArrayBuffers. */
export function copyInput(payload: unknown, copyBinary = true): unknown {
  return copyValue(payload, true, copyBinary)
}

/** One ordered response stream per invocation. The transport owns correlation. */
export type RpcFrame = { seq: number } & (
  | { type: 'value', value: unknown }
  | { type: 'delta', delta: Delta }
  | { type: 'return', empty?: boolean }
  | { type: 'error', error: string }
)

export function isRpcFrame(value: unknown): value is RpcFrame {
  if (!value || typeof value !== 'object' || !('type' in value) || !('seq' in value)
    || typeof value.seq !== 'number' || !Number.isSafeInteger(value.seq) || value.seq < 0) return false
  switch (value.type) {
    case 'value': return true // JSON omits an undefined result.
    case 'delta': return 'delta' in value && !!value.delta && typeof value.delta === 'object' && !Array.isArray(value.delta)
    case 'return': return !('empty' in value) || typeof value.empty === 'boolean'
    case 'error': return 'error' in value && typeof value.error === 'string'
    default: return false
  }
}

export interface RpcInvoker {
  invoke(route: string, payload?: unknown, controller?: AbortController, peer?: RpcPeer): unknown
}

export interface RpcTransport {
  /** Start once. The returned function detaches this evaluation only. */
  start(route: string, payload: unknown, receive: (frame: RpcFrame) => void, fail: (error: Error) => void): () => void
  subscribe(topic: string, listener: (payload: unknown) => void): () => void
  /** Connection lifecycle; never an instruction to replay an action. */
  onDisconnect?(listener: () => void): () => void
  onReconnect?(listener: () => void): () => void
}

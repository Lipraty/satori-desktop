import type { Delta } from '@cordisjs/muon'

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
  invoke(route: string, payload?: unknown, controller?: AbortController): unknown
}

export interface RpcTransport {
  /** Start once. The returned function detaches this evaluation only. */
  start(route: string, payload: unknown, receive: (frame: RpcFrame) => void, fail: (error: Error) => void): () => void
  subscribe(topic: string, listener: (payload: unknown) => void): () => void
  /** Connection lifecycle; never an instruction to replay an action. */
  onDisconnect?(listener: () => void): () => void
  onReconnect?(listener: () => void): () => void
}

import type { Delta } from '@cordisjs/muon'
import type { RpcPeer } from './rpc.ts'

function checkValue(value: unknown) {
  if (typeof value === 'function' || typeof value === 'symbol'
    || typeof value === 'number' && !Number.isFinite(value)
    || value && typeof value === 'object' && 'toJSON' in value && typeof value.toJSON === 'function')
    throw new TypeError('RPC value is not JSON-compatible.')
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('RPC value is not JSON-compatible.')
  }
}

// One trailing n marks a bigint. Each literal string in that family gets one more n.
const bigintLiteral = /^(?:0|-?[1-9]\d*)n+$/

function encodeScalar(value: unknown) {
  if (typeof value === 'bigint') return `${value}n`
  if (typeof value === 'string' && bigintLiteral.test(value)) return value + 'n'
  return value
}

export function encodeJson(value: unknown) {
  return JSON.stringify(value, function (key, next: unknown) {
    checkValue((this as Record<string, unknown>)[key])
    return encodeScalar(next)
  })
}

export function decodeJson(text: string): unknown {
  return JSON.parse(text, (_, value: unknown) => {
    if (typeof value !== 'string' || !bigintLiteral.test(value)) return value
    const raw = value.slice(0, -1)
    return raw.endsWith('n') ? raw : BigInt(raw)
  })
}

function copyValue(root: unknown, binary: boolean, copyBinary = true): unknown {
  if (!root || typeof root !== 'object') {
    checkValue(root)
    return typeof root === 'number' && root === 0 ? 0 : root
  }
  const parents = new Set<object>()
  let binaries: Set<ArrayBuffer> | undefined

  function copy(value: unknown): unknown {
    if (binary && value instanceof ArrayBuffer) {
      if (copyBinary || binaries?.has(value)) return value.slice(0)
      ;(binaries ??= new Set()).add(value)
      return value
    }
    checkValue(value)
    if (typeof value === 'number' && value === 0) return 0
    if (!value || typeof value !== 'object') return value
    if (parents.has(value)) throw new TypeError('Converting circular structure to JSON')
    parents.add(value)

    let result: unknown
    if (Array.isArray(value)) {
      const array: unknown[] = []
      const args = binary && value === root
      for (let i = 0; i < value.length; i++) {
        const item = copy(value[i])
        array.push(args ? item : item ?? null)
      }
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

  return copy(root)
}

export function copyOutput<T>(value: T): T {
  return copyValue(value, false) as T
}

/** Encode input once; binary paths refer to placeholders in the JSON envelope. */
export function encodeInput(route: string, args: unknown[]) {
  const parents = new WeakMap<object, { owner: object, key: string }>()
  const binaries: { path: string[], data: ArrayBuffer }[] = []
  // JSON turns undefined array entries into null. Only argument positions are special.
  const missing: number[] = []
  for (let i = 0; i < args.length; i++) if (args[i] === undefined) missing.push(i)
  const json = JSON.stringify({ route, args, undefined: missing.length ? missing : undefined }, function (key, value: unknown) {
    const parent = parents.get(this)
    const original = (this as Record<string, unknown>)[key]
    if (!(original instanceof ArrayBuffer)) checkValue(original)
    if (value === null || typeof value !== 'object') return encodeScalar(value)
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

/** Local calls and MessagePort preserve undefined arguments without JSON metadata. */
export function copyInput(args: unknown[], copyBinary = true): unknown[] {
  return copyValue(args, true, copyBinary) as unknown[]
}

/** One ordered response stream per invocation. The transport owns correlation. */
export type RpcFrame = { seq: number } & (
  | { type: 'value', value: unknown }
  | { type: 'delta', delta: Delta }
  | { type: 'return', empty?: boolean }
  | { type: 'error', error: string }
)

function isRpcFrame(value: unknown): value is RpcFrame {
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

export function readFrame(value: unknown): RpcFrame {
  if (!isRpcFrame(value)) throw new Error('Invalid RPC frame.')
  return value
}

export function subscriptions(logger: { error(message: string): void } = console) {
  type Listener = (payload: unknown) => void
  const topics = new Map<string, Set<Listener>>()
  return {
    subscribe(topic: string, listener: Listener) {
      const listeners = topics.get(topic) ?? new Set<Listener>()
      if (!listeners.size) topics.set(topic, listeners)
      const subscription: Listener = payload => listener(payload)
      listeners.add(subscription)
      return () => {
        if (listeners.delete(subscription) && !listeners.size && topics.get(topic) === listeners) topics.delete(topic)
      }
    },
    emit(topic: string, payload: unknown) {
      const listeners = topics.get(topic)
      if (!listeners) return
      for (const listener of listeners) {
        try { listener(payload && typeof payload === 'object' ? structuredClone(payload) : payload) }
        catch { logger.error('An RPC event listener failed.') }
      }
    },
    clear() { topics.clear() },
  }
}

export interface RpcInvoker {
  invoke(route: string, args: unknown[], controller?: AbortController, peer?: RpcPeer): unknown
}

export interface RpcTransport {
  /** Start once. The returned function detaches this evaluation only. */
  start(route: string, args: unknown[], receive: (frame: RpcFrame) => void, fail: (error: Error) => void): () => void
  subscribe(topic: string, listener: (payload: unknown) => void): () => void
  /** Connection lifecycle; never an instruction to replay an action. */
  onDisconnect?(listener: () => void): () => void
  onReconnect?(listener: () => void): () => void
}

export const sseHeartbeat = ': keepalive\n\n'
export const sseConnected = ': connected\n\n'
export const ndjsonHeartbeat = '\n'

export function encodeEvent(topic: string, payload: unknown) {
  return 'data: ' + encodeJson({ topic, payload }) + '\n\n'
}

export function readEvent(data: string) {
  let message: unknown
  try { message = decodeJson(data) } catch { return }
  if (isMessage(message) && typeof message.topic === 'string') return { topic: message.topic, payload: message.payload }
}

export function encodeFrame(frame: RpcFrame, maxBytes: number, controller: AbortController) {
  try {
    const json = encodeJson(frame)!
    if (Buffer.byteLength(json) > maxBytes) throw new Error('RPC frame is too large.')
    return { data: json + '\n', invalid: false }
  } catch (error) {
    controller.abort(error)
    const json = encodeJson({
      seq: frame.seq, type: 'error', error: error instanceof Error ? error.message : 'RPC result is not JSON-compatible.',
    })
    return { data: json + '\n', invalid: true }
  }
}

export async function readFrames(body: ReadableStream<Uint8Array>, maxBytes: number, receive: (frame: RpcFrame) => boolean) {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = new Uint8Array(0)
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) throw new Error(size ? 'Incomplete RPC frame.' : 'RPC stream ended without a terminal frame.')
      let start = 0
      for (;;) {
        const end = value.indexOf(10, start)
        const part = value.subarray(start, end < 0 ? value.length : end)
        const previous = size
        size += part.byteLength
        if (size > maxBytes) throw new Error('RPC frame is too large.')
        if (previous || end < 0) {
          if (pending.length < size) {
            const capacity = Math.min(maxBytes, Math.max(size, pending.length * 2, 4096))
            const buffer = new Uint8Array(capacity)
            buffer.set(pending.subarray(0, previous))
            pending = buffer
          }
          pending.set(part, previous)
        }
        if (end < 0) break
        // Empty lines keep idle responses alive without advancing the call.
        if (size) {
          const bytes = previous ? pending.subarray(0, size) : part
          let value: unknown
          try { value = decodeJson(decoder.decode(bytes)) } catch { throw new Error('Invalid RPC frame.') }
          const frame = readFrame(value)
          size = 0
          if (!receive(frame)) {
            // The result is already delivered. Let a healthy response reach
            // EOF instead of cancelling every completed fetch in Chromium.
            if (frame.type === 'return' || frame.type === 'error') {
              const deadline = setTimeout(() => { void reader.cancel().catch(() => {}) }, 5000)
              try { await reader.read() } finally { clearTimeout(deadline) }
            }
            return
          }
        }
        start = end + 1
        if (start === value.length) break
      }
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function boundedResponse(body: ReadableStream<Uint8Array>, maxBytes: number, contentType?: string) {
  async function* boundedChunks() {
    let size = 0
    // Server requests must remain drainable after a parse failure.
    for await (const chunk of body.values({ preventCancel: contentType !== undefined })) {
      size += chunk.byteLength
      if (size > maxBytes) throw new Error('RPC request body is too large.')
      yield chunk
    }
  }
  const chunks = boundedChunks()
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await chunks.next()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    async cancel() { await chunks.return(undefined) },
  }, { highWaterMark: 0 })
  return new Response(stream, contentType ? { headers: { 'Content-Type': contentType } } : undefined)
}

export interface RpcRequest {
  route: string
  args: unknown[]
}

export function encodeRequest(route: string, args: unknown[], maxBinaries: number, maxBinaryBytes: number) {
  const { json, binaries } = encodeInput(route, args)
  if (!binaries.length) return json
  if (binaries.length > maxBinaries || binaries.reduce((size, { data }) => size + data.byteLength, 0) > maxBinaryBytes)
    throw new Error('RPC request body is too large.')
  const form = new FormData()
  form.append('rpc', json)
  form.append('binaries', JSON.stringify(binaries.map(({ path }) => path)))
  for (const [index, { data }] of binaries.entries()) form.append(String(index), new Blob([data]))
  return form
}

export function parseRpc(input: unknown): RpcRequest {
  if (!input || typeof input !== 'object' || !('route' in input) || typeof input.route !== 'string' || !input.route)
    throw new Error('Expected an RPC route name.')
  if (!('args' in input) || !Array.isArray(input.args)) throw new Error('Expected an RPC argument list.')
  const { route, args } = input
  if ('undefined' in input) {
    if (!Array.isArray(input.undefined)) throw new Error('Invalid undefined argument positions.')
    for (const index of input.undefined) {
      if (!Number.isSafeInteger(index) || args[index] !== null) throw new Error('Invalid undefined argument position.')
      args[index] = undefined
    }
  }
  return { route, args }
}

function invalidFiles(): never {
  throw new Error('Invalid RPC binary envelope.')
}

export async function decodeMultipart(form: FormData, maxMetadataBytes: number, maxBinaries: number, maxBinaryBytes: number): Promise<RpcRequest> {
  const metadata = form.getAll('rpc')
  const paths = form.getAll('binaries')
  if (metadata.length !== 1 || typeof metadata[0] !== 'string' || paths.length !== 1 || typeof paths[0] !== 'string')
    invalidFiles()
  if (Buffer.byteLength(metadata[0]) + Buffer.byteLength(paths[0]) > maxMetadataBytes)
    throw new Error('RPC request body is too large.')
  const input = parseRpc(decodeJson(metadata[0]))
  const pointers: unknown = JSON.parse(paths[0])
  if (!Array.isArray(pointers) || !pointers.length || pointers.length > maxBinaries) invalidFiles()
  const files = new Map<string, File>()
  let size = 0
  for (const [key, value] of form) {
    if (key === 'rpc' || key === 'binaries') continue
    if (!(value instanceof File) || files.has(key)) invalidFiles()
    size += value.size
    files.set(key, value)
  }
  if (files.size !== pointers.length) invalidFiles()
  if (size > maxBinaryBytes) throw new Error('RPC request body is too large.')
  for (const [index, path] of pointers.entries()) {
    const file = files.get(String(index))
    if (!file || !Array.isArray(path) || path[0] !== 'args' || !path.every(key => typeof key === 'string')) invalidFiles()
    let target: unknown = input
    for (const key of path.slice(0, -1)) {
      if (!target || typeof target !== 'object' || !Object.hasOwn(target, key)) invalidFiles()
      target = (target as Record<string, unknown>)[key]
    }
    const key = path[path.length - 1]
    if (!target || typeof target !== 'object' || !Object.hasOwn(target, key) || (target as Record<string, unknown>)[key] !== null)
      invalidFiles()
    ;(target as Record<string, unknown>)[key] = await file.arrayBuffer()
  }
  return input
}

function isMessage(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

export const portMessage = {
  start(id: number, route: string, args: unknown[]) { return { type: 'start', id, route, args } as const },
  pull(id: number) { return { type: 'pull', id } as const },
  cancel(id: number) { return { type: 'cancel', id } as const },
  received: { type: 'received' } as const,
  frame(id: number, frame: RpcFrame) { return { type: 'frame', id, frame } as const },
  failure(id: number, error: unknown) {
    return { type: 'failure', id, error: error instanceof Error ? error.message : String(error) } as const
  },
  event(topic: string, payload: unknown) { return { type: 'event', topic, payload: copyOutput(payload) } as const },
}

type PortRequest = typeof portMessage.received | ReturnType<typeof portMessage.start | typeof portMessage.pull | typeof portMessage.cancel>
type PortResponse = ReturnType<typeof portMessage.event | typeof portMessage.failure> | { type: 'frame', id: number, frame: unknown }

export function readPortRequest(message: unknown) {
  if (!isMessage(message)) return
  if (message.type === 'received') return portMessage.received
  if (!Number.isSafeInteger(message.id) || (message.id as number) < 0) return
  if (message.type === 'pull' || message.type === 'cancel' ||
      message.type === 'start' && typeof message.route === 'string' && Array.isArray(message.args))
    return message as PortRequest
}

export function readPortResponse(message: unknown) {
  if (!isMessage(message)) return
  if (message.type === 'event' && typeof message.topic === 'string') return message as PortResponse
  if (!Number.isSafeInteger(message.id)) return
  if (message.type === 'failure' && typeof message.error !== 'string')
    return portMessage.failure(message.id as number, 'Invalid RPC transport failure.')
  if (message.type === 'frame' || message.type === 'failure') return message as PortResponse
}

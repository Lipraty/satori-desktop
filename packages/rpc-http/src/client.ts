import { isRpcFrame, startCall, type RpcFrame, type RpcTransport } from '@satoriapp/rpc'
import type { Context } from 'cordis'
import { checkJson, isLoopbackHost, MAX_BINARIES, MAX_BINARY_BYTES, MAX_FRAME_BYTES, MAX_METADATA_BYTES } from './wire.ts'

export function normalizeRemoteUrl(input: string, token?: string): string {
  const value = input.trim()
  const url = URL.parse(value)
  if (!url || !/^https?:\/\//i.test(value) || (url.protocol !== 'http:' && url.protocol !== 'https:'))
    throw new Error('Enter an HTTP or HTTPS server URL.')
  if (url.username || url.password)
    throw new Error('The server URL must not contain credentials.')
  if (value.includes('?') || value.includes('#'))
    throw new Error('The server URL must not contain a query or fragment.')
  if (token && url.protocol !== 'https:' && !isLoopbackHost(url.hostname))
    throw new Error('Authenticated RPC requires an HTTPS or loopback server URL.')
  return url.origin + url.pathname.replace(/\/+$/, '')
}

function encode(route: string, payload: unknown) {
  const parents = new WeakMap<object, { owner: object, key: string }>()
  const binaries: { path: string[], data: ArrayBuffer }[] = []
  let size = 0
  const json = JSON.stringify({ route, payload }, function (key, value: unknown) {
    const parent = parents.get(this)
    const original = this[key]
    if (!(original instanceof ArrayBuffer)) checkJson(original)
    if (value === null || typeof value !== 'object') return value
    if (value instanceof ArrayBuffer) {
      size += value.byteLength
      if (binaries.length === MAX_BINARIES || size > MAX_BINARY_BYTES)
        throw new Error('RPC request body is too large.')
      const path = [key]
      for (let next = parent; next; next = parents.get(next.owner)) path.push(next.key)
      path.reverse()
      binaries.push({ path, data: value })
      return null
    }
    if (key || parent) parents.set(value, { owner: this, key })
    return value
  })
  if (!binaries.length) return json
  const form = new FormData()
  form.append('rpc', json)
  form.append('binaries', JSON.stringify(binaries.map(({ path }) => path)))
  for (const [index, { data }] of binaries.entries()) form.append(String(index), new Blob([data]))
  return form
}

async function readFrames(body: ReadableStream<Uint8Array>, receive: (frame: RpcFrame) => boolean) {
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
        if (size > MAX_FRAME_BYTES) throw new Error('RPC frame is too large.')
        if (previous || end < 0) {
          if (pending.length < size) {
            const capacity = Math.min(MAX_FRAME_BYTES, Math.max(size, pending.length * 2, 4096))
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
          let frame: unknown
          try { frame = JSON.parse(decoder.decode(bytes)) } catch { throw new Error('Invalid RPC frame.') }
          if (!isRpcFrame(frame)) throw new Error('Invalid RPC frame.')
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

async function readEnvelope(response: Response): Promise<unknown> {
  if (!response.body) return
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_METADATA_BYTES) {
        await reader.cancel()
        return
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return JSON.parse(text)
  } catch {
    // No valid control envelope; use the HTTP status rather than the raw body.
    return
  } finally {
    reader.releaseLock()
  }
}

async function responseError(response: Response) {
  const result = await readEnvelope(response)
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false
    && 'error' in result && typeof result.error === 'string') return new Error(result.error)
  return new Error(`RPC request failed (HTTP ${response.status}).`)
}

function waitFor<T>(input: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  if (signal.aborted) {
    reject(signal.reason)
  } else {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve(input).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  }
  return promise
}

export function createHttpTransport(ctx: Context, baseUrl = '', token?: string) {
  const base = baseUrl === '' ? '' : normalizeRemoteUrl(baseUrl, token)
  if (token && !base) normalizeRemoteUrl(location.origin, token)
  const events = new EventSource(`${base}/rpc/events`)
  const abort = new AbortController()
  const { signal } = abort
  const { promise: ready, resolve, reject } = Promise.withResolvers<void>()
  const listeners = new Map<string, Set<{ listener: (payload: unknown) => void }>>()
  const disconnectListeners = new Set<() => void>()
  const reconnectListeners = new Set<() => void>()
  const activeCalls = new Set<() => void>()
  let state: 'initial' | 'connected' | 'disconnected' = 'initial'
  const timeout = setTimeout(onInitialError, 10_000)
  // The transport may be disposed before anyone awaits its readiness.
  void ready.catch(() => {})

  function onInitialError() {
    clearTimeout(timeout)
    events.close()
    reject(new Error('Unable to connect to the RPC server. Check the URL and the server’s allowed origins.'))
  }

  ctx.effect(() => () => {
    clearTimeout(timeout)
    events.close()
    const error = new Error('RPC transport closed.')
    for (const fail of activeCalls) fail()
    abort.abort(error)
    reject(error)
  })

  events.addEventListener('error', () => {
    if (state === 'initial') return onInitialError()
    if (state !== 'connected') return
    state = 'disconnected'
    for (const listener of disconnectListeners) listener()
  }, { signal })
  events.addEventListener('open', () => {
    const previous = state
    state = 'connected'
    if (previous === 'initial') {
      clearTimeout(timeout)
      resolve()
    } else if (previous === 'disconnected') {
      for (const listener of reconnectListeners) listener()
    }
  }, { signal })
  events.addEventListener('message', (event) => {
    let message: unknown
    try { message = JSON.parse(event.data) } catch { return }
    if (!message || typeof message !== 'object' || !('topic' in message) || typeof message.topic !== 'string') return
    const payload = 'payload' in message ? message.payload : undefined
    const subscribers = listeners.get(message.topic)
    if (!subscribers) return
    for (const { listener } of subscribers) {
      try { listener(payload) } catch { ctx.logger.error('An RPC event listener failed.') }
    }
  }, { signal })

  const transport: RpcTransport & { ready: Promise<void> } = {
    ready,
    start(route, payload, receive, fail) {
      signal.throwIfAborted()
      let body: string | FormData
      try {
        // Fix the entire input, including binary contents, at call time.
        body = encode(route, payload)
      } catch (error) {
        let active = true
        queueMicrotask(() => {
          if (active) fail(error instanceof Error ? error : new Error(String(error)))
        })
        return () => { active = false }
      }

      const controller = new AbortController()
      let active = true
      let terminal = false
      const forget = () => {
        active = false
        activeCalls.delete(onDispose)
      }
      const failCall = (error: unknown) => {
        if (!active) return
        forget()
        controller.abort()
        fail(error instanceof Error ? error : new Error(String(error)))
      }
      const onDispose = () => failCall(new Error('RPC transport closed.'))
      activeCalls.add(onDispose)

      void (async () => {
        await waitFor(ready, controller.signal)
        controller.signal.throwIfAborted()
        const headers: Record<string, string> = { Accept: 'application/x-ndjson' }
        if (typeof body === 'string') headers['Content-Type'] = 'application/json'
        if (token) headers.Authorization = `Bearer ${token}`
        const response = await fetch(`${base}/rpc`, {
          method: 'POST', headers, body, redirect: 'error', signal: controller.signal,
        })
        if (!response.ok) throw await responseError(response)
        if (response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/x-ndjson'
            || !response.body)
          throw new Error(`Invalid RPC response (HTTP ${response.status}).`)

        await readFrames(response.body, frame => {
          if (!active) return false
          terminal = frame.type === 'return' || frame.type === 'error'
          try {
            receive(frame)
          } catch (error) {
            terminal = false
            throw error
          }
          if (terminal) forget()
          return active
        })
      })().catch(failCall)

      return () => {
        if (!active || terminal) return
        forget()
        controller.abort()
      }
    },
    subscribe(topic, listener) {
      const subscribers = listeners.get(topic) ?? new Set()
      listeners.set(topic, subscribers)
      const subscription = { listener }
      subscribers.add(subscription)
      return () => {
        if (!subscribers.delete(subscription) || subscribers.size) return
        listeners.delete(topic)
      }
    },
    onDisconnect(listener: () => void) {
      disconnectListeners.add(listener)
      if (state === 'disconnected') listener()
      return () => { disconnectListeners.delete(listener) }
    },
    onReconnect(listener: () => void) {
      reconnectListeners.add(listener)
      return () => { reconnectListeners.delete(listener) }
    },
  }
  return Object.assign(transport, {
    call<T = unknown>(route: string, payload?: unknown) {
      return startCall<T>(transport, route, payload)
    },
  })
}

import { boundedResponse, decodeJson, encodeRequest, readEvent, readFrames, subscriptions, type RpcTransport } from '@satoriapp/rpc'
import type { Context } from 'cordis'
import { isLoopbackHost, MAX_BINARIES, MAX_BINARY_BYTES, MAX_FRAME_BYTES, MAX_METADATA_BYTES } from './wire.ts'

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

async function responseError(response: Response) {
  const result: unknown = response.body
    ? await boundedResponse(response.body, MAX_METADATA_BYTES).text().then(decodeJson).catch(() => undefined)
    : undefined
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false
    && 'error' in result && typeof result.error === 'string') return new Error(result.error)
  return new Error(`RPC result is unknown (HTTP ${response.status}).`)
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

export function createHttpTransport(ctx: Context, baseUrl = '', token?: string): RpcTransport {
  const base = baseUrl === '' ? '' : normalizeRemoteUrl(baseUrl, token)
  if (token && !base) normalizeRemoteUrl(location.origin, token)
  const events = new EventSource(`${base}/rpc/events`)
  const abort = new AbortController()
  const { signal } = abort
  const { promise: ready, resolve, reject } = Promise.withResolvers<void>()
  const listeners = subscriptions(ctx.logger)
  const disconnectListeners = new Set<() => void>()
  const reconnectListeners = new Set<() => void>()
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
    listeners.clear()
    const error = new Error('RPC transport closed.')
    abort.abort(error)
    reject(error)
  })

  events.addEventListener('error', () => {
    if (state === 'initial') {
      if (events.readyState !== undefined && events.readyState === EventSource.CLOSED) onInitialError()
      return
    }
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
    const message = readEvent(event.data)
    if (message) listeners.emit(message.topic, message.payload)
  }, { signal })

  return {
    start(route, args, receive, fail) {
      signal.throwIfAborted()
      let body: string | FormData
      try {
        // Fix the entire input, including binary contents, at call time.
        body = encodeRequest(route, args, MAX_BINARIES, MAX_BINARY_BYTES)
      } catch (error) {
        let active = true
        queueMicrotask(() => {
          if (active) fail(error instanceof Error ? error : new Error(String(error)))
        })
        return () => { active = false }
      }

      const controller = new AbortController()
      let active = true
      let dispatched = false
      let terminal = false
      let lastSeq = -1
      const forget = () => {
        active = false
        signal.removeEventListener('abort', onDispose)
      }
      const failCall = (error: unknown, uncertain = dispatched) => {
        if (!active) return
        forget()
        controller.abort()
        const cause = error instanceof Error ? error : new Error(String(error))
        fail(uncertain ? new Error(`RPC result is unknown: ${cause.message}`, { cause }) : cause)
      }
      const onDispose = () => failCall(new Error('RPC transport closed.'))
      signal.addEventListener('abort', onDispose, { once: true })

      void (async () => {
        await waitFor(ready, controller.signal)
        controller.signal.throwIfAborted()
        const headers: Record<string, string> = { Accept: 'application/x-ndjson' }
        if (typeof body === 'string') headers['Content-Type'] = 'application/json'
        if (token) headers.Authorization = `Bearer ${token}`
        dispatched = true
        const response = await fetch(`${base}/rpc`, {
          method: 'POST', headers, body, redirect: 'error', signal: controller.signal,
        })
        if (!response.ok) {
          failCall(await responseError(response), false)
          return
        }
        if (response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/x-ndjson'
            || !response.body)
          throw new Error(`Invalid RPC response (HTTP ${response.status}).`)

        await readFrames(response.body, MAX_FRAME_BYTES, frame => {
          if (!active) return false
          // A repeated terminal frame must not close a still-active evaluation.
          if (frame.seq <= lastSeq) return true
          lastSeq = frame.seq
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
    subscribe: listeners.subscribe,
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
}

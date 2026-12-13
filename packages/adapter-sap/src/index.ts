import { setTimeout as sleep } from 'node:timers/promises'
import type {} from '@cordisjs/http'
import { decodeEvent, decodeLogins, type ImEvents } from '@satoriapp/protocol'
import { defineComponent, type Context, type Fiber } from 'cordis'
import Schema from 'schemastery'
import { createMediaResolver, SapIM } from './service.ts'

export const Config = Schema.object({
  baseUrl: Schema.transform(Schema.string().required(), (value, options) => {
    try { apiUrl(value) } catch { throw new Schema.ValidationError('Invalid or insecure SAP server URL.', options ?? {}) }
    return value
  }, true).required().description('SAP server base URL.'),
  token: Schema.string().pattern(/^[!-~]+$/).role('secret').required().description('SAP bearer token.'),
  retryInterval: Schema.number().min(10).max(30_000).default(1000).description('Initial reconnection delay in milliseconds.'),
})
export type Config = Schemastery.TypeT<typeof Config>

const handshakeTimeout = 10_000
const heartbeatInterval = 10_000
const maxBackoff = 30_000
const maxFrameBytes = 2 * 1024 * 1024
const maxPendingEvents = 1024
const maxPendingBytes = 4 * 1024 * 1024

function apiUrl(baseUrl: string) {
  let endpoint: URL
  try { endpoint = new URL(baseUrl) } catch { throw new TypeError('Invalid SAP base URL.') }
  const loopback = endpoint.hostname === 'localhost' || endpoint.hostname === '[::1]'
    || /^127(?:\.\d{1,3}){3}$/.test(endpoint.hostname)
  if ((endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback))
    || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new TypeError('SAP requires HTTPS or loopback HTTP without URL credentials, query, or fragment.')
  }
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/'
  return new URL('v1/', endpoint)
}

function connect(ctx: Context, config: Config) {
  const lifetime = new AbortController()
  const api = apiUrl(config.baseUrl)
  const events = new URL('events', api)
  events.protocol = api.protocol === 'https:' ? 'wss:' : 'ws:'
  let delay = config.retryInterval
  let retired: Promise<void> = Promise.resolve()

  async function session(socket: WebSocket) {
    const controller = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, controller.signal])
    const disconnected = Promise.withResolvers<boolean>()
    const close = () => controller.abort()
    let service: SapIM | undefined
    let provider: Fiber<void> | undefined
    let sequence: number | undefined
    let pending: { type: keyof ImEvents, event: ImEvents[keyof ImEvents] }[] | undefined
    let pendingBytes = 0
    let heartbeat: NodeJS.Timeout | undefined
    let awaitingPong = false
    const handshake = setTimeout(close, handshakeTimeout)
    handshake.unref()

    function withdraw() {
      service?.dispose()
      const fiber = provider
      provider = undefined
      if (fiber) retired = fiber.dispose().catch(error => ctx.logger.error(error))
    }

    function cleanup() {
      clearTimeout(handshake)
      clearInterval(heartbeat)
      withdraw()
      try { socket.close(1000) } catch { /* A failed connection may already be closing. */ }
      disconnected.resolve(false)
    }

    if (signal.aborted) {
      cleanup()
      return false
    }
    signal.addEventListener('abort', cleanup, { once: true })

    async function publish(service: SapIM) {
      try {
        // The replacement must not overlap consumers of a retiring provider.
        await retired
        if (signal.aborted || !ctx.fiber.isRunning) return
        const fiber = provider = ctx.use(scope => {
          scope.on('im/internal', createMediaResolver(ctx, api, config.token, signal), { prepend: true })
          scope.provide('im', service)
        })
        if (signal.aborted || !ctx.fiber.isRunning) {
          withdraw()
          return
        }
        await fiber
        if (signal.aborted || !ctx.fiber.isRunning) return
        if (!fiber.isReady) return close()
        // Let newly injected consumers register listeners before delivering buffered events.
        await Promise.resolve()
        if (signal.aborted || !ctx.fiber.isRunning) return
        const buffered = pending
        pending = undefined
        for (const item of buffered ?? []) service.dispatch(item.type, item.event)
      } catch {
        close()
      }
    }

    socket.addEventListener('open', () => {
      if (signal.aborted || !ctx.fiber.isRunning) return
      try {
        socket.send(JSON.stringify({ op: 3, body: { token: config.token } }))
      } catch {
        close()
      }
    }, { signal })
    socket.addEventListener('message', ({ data }) => {
      if (signal.aborted || !ctx.fiber.isRunning) return
      try {
        if (typeof data !== 'string') throw new TypeError('Invalid SAP frame.')
        const bytes = Buffer.byteLength(data)
        if (bytes > maxFrameBytes) throw new TypeError('SAP frame too large.')
        const frame: unknown = JSON.parse(data)
        if (!frame || typeof frame !== 'object' || !('op' in frame)) throw new TypeError('Invalid SAP frame.')
        const body = 'body' in frame ? frame.body : undefined
        if (frame.op === 4) {
          if (service || !body || typeof body !== 'object' || !('sn' in body)
            || typeof body.sn !== 'number' || !Number.isSafeInteger(body.sn) || body.sn < 0 || !('logins' in body)) {
            throw new TypeError('Invalid SAP ready frame.')
          }
          const logins = decodeLogins(body.logins)
          service = new SapIM(ctx, api, config.token, logins)
          sequence = body.sn
          pending = []
          void publish(service)
          clearTimeout(handshake)
          delay = config.retryInterval
          heartbeat = setInterval(() => {
            if (signal.aborted || !ctx.fiber.isRunning) return
            if (awaitingPong) return close()
            awaitingPong = true
            try { socket.send(JSON.stringify({ op: 1, body: {} })) } catch { close() }
          }, heartbeatInterval)
          heartbeat.unref()
        } else if (frame.op === 0) {
          if (!service || sequence === undefined) throw new TypeError('SAP event before ready.')
          const decoded = decodeEvent(body)
          if (decoded.sn <= sequence) return
          if (decoded.sn !== sequence + 1) throw new TypeError('SAP event sequence gap.')
          sequence = decoded.sn
          if (pending) {
            pendingBytes += bytes
            if (pending.length >= maxPendingEvents || pendingBytes > maxPendingBytes)
              throw new TypeError('SAP event buffer exceeded.')
            service.receive(decoded.type, decoded.event, false)
            pending.push(decoded)
          } else {
            service.receive(decoded.type, decoded.event)
          }
        } else if (frame.op === 2) {
          if (!service) throw new TypeError('SAP heartbeat before ready.')
          awaitingPong = false
        } else if (frame.op === 1) {
          if (!service) throw new TypeError('SAP heartbeat before ready.')
          socket.send(JSON.stringify({ op: 2, body: {} }))
        } else {
          throw new TypeError('Unknown SAP frame.')
        }
      } catch {
        close()
      }
    }, { signal })
    socket.addEventListener('error', close, { signal })
    socket.addEventListener('close', event => {
      if (signal.aborted) return
      // Preserve an authentication failure before aborting the session.
      disconnected.resolve(event.code === 1008)
      close()
    }, { signal })

    return disconnected.promise
  }

  async function run() {
    while (!lifetime.signal.aborted && ctx.fiber.isRunning) {
      let socket: WebSocket | undefined
      try { socket = ctx.std.http.ws(events) } catch { /* Retry a failed connection. */ }
      if (socket && await session(socket)) return
      if (lifetime.signal.aborted || !ctx.fiber.isRunning) return
      const wait = delay
      delay = Math.min(maxBackoff, delay * 2)
      try {
        await sleep(wait, undefined, { signal: lifetime.signal, ref: false })
      } catch (error) {
        if (!lifetime.signal.aborted) throw error
      }
    }
  }

  void run().catch(error => ctx.logger.error(error))
  return () => lifetime.abort()
}

export default defineComponent({
  name: 'sad:adapter-sap',
  inject: ['std:http'],
  Config,
  apply(ctx, config) {
    return connect(ctx, config)
  },
})

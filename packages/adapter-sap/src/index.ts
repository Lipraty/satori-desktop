import type {} from '@cordisjs/http'
import { decodeEvent, decodeLogins, type ImEvents } from '@satoriapp/protocol'
import { defineComponent, type Context } from 'cordis'
import Schema from 'schemastery'
import { SapIM } from './service.ts'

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

class Connection {
  private readonly ctx: Context
  private readonly config: Config
  private readonly api: URL
  private readonly events: URL
  private delay: number
  private stopped = false
  private socket?: WebSocket
  private retry?: ReturnType<typeof setTimeout>
  private handshake?: ReturnType<typeof setTimeout>
  private heartbeat?: ReturnType<typeof setInterval>
  private awaitingPong = false
  private sequence?: number
  private service?: SapIM
  private releaseService?: () => Promise<void>
  private retired: Promise<void> = Promise.resolve()
  private pending?: { type: keyof ImEvents, event: ImEvents[keyof ImEvents] }[]
  private pendingBytes = 0

  constructor(ctx: Context, config: Config) {
    this.ctx = ctx
    this.config = config
    this.api = apiUrl(config.baseUrl)
    this.events = new URL('events', this.api)
    this.events.protocol = this.api.protocol === 'https:' ? 'wss:' : 'ws:'
    this.delay = config.retryInterval
  }

  start() {
    this.connect()
  }

  stop() {
    this.stopTransport()
    this.withdraw()
  }

  private stopTransport() {
    this.stopped = true
    clearTimeout(this.retry)
    this.retry = undefined
    const socket = this.socket
    this.socket = undefined
    this.clearConnectionTimers()
    if (socket) {
      try { socket.close(1000) } catch { /* A failed connection may already be closing. */ }
    }
  }

  private clearConnectionTimers() {
    clearTimeout(this.handshake)
    clearInterval(this.heartbeat)
    this.handshake = undefined
    this.heartbeat = undefined
    this.awaitingPong = false
    this.sequence = undefined
  }

  private withdraw() {
    this.service?.dispose()
    this.service = undefined
    this.pending = undefined
    this.pendingBytes = 0
    const release = this.releaseService
    this.releaseService = undefined
    if (release) {
      const retired = release().catch(error => this.ctx.logger.error(error))
      this.retired = Promise.all([this.retired, retired]).then(() => {})
    }
  }

  private async publish(socket: WebSocket, service: SapIM) {
    try {
      // A previous provider may still be waiting for dependent fibers to unload.
      await this.retired
      if (this.socket !== socket || this.stopped || !this.ctx.fiber.isRunning) return
      const fiber = this.ctx.use(scope => {
        scope.provide('im', service)
      })
      this.releaseService = () => fiber.dispose()
      await fiber
      if (this.socket !== socket || this.stopped || !this.ctx.fiber.isRunning || !fiber.isReady) return
      // Let newly injected consumers register listeners before delivering buffered events.
      await Promise.resolve()
      if (this.socket !== socket || this.stopped || !this.ctx.fiber.isRunning) return
      const pending = this.pending
      this.pending = undefined
      this.pendingBytes = 0
      for (const item of pending ?? []) service.dispatch(item.type, item.event)
    } catch {
      this.disconnected(socket)
    }
  }

  private disconnected(socket: WebSocket, permanent = false) {
    if (this.socket !== socket) return
    this.socket = undefined
    this.clearConnectionTimers()
    this.withdraw()
    try { socket.close(1000) } catch { /* A failed connection may already be closing. */ }
    if (permanent) this.stopped = true
    else this.reconnect()
  }

  private reconnect() {
    if (this.stopped || !this.ctx.fiber.isRunning) return
    const delay = this.delay
    this.delay = Math.min(maxBackoff, this.delay * 2)
    this.retry = setTimeout(() => {
      this.retry = undefined
      this.connect()
    }, delay)
    this.retry.unref()
  }

  private connect() {
    if (this.stopped || !this.ctx.fiber.isRunning) return
    let socket: WebSocket
    try {
      socket = this.ctx.std.http.ws(this.events)
    } catch {
      return this.reconnect()
    }
    this.socket = socket
    this.handshake = setTimeout(() => this.disconnected(socket), handshakeTimeout)
    this.handshake.unref()

    socket.addEventListener('open', () => {
      if (this.socket !== socket || this.stopped) return
      try {
        socket.send(JSON.stringify({ op: 3, body: { token: this.config.token } }))
      } catch {
        this.disconnected(socket)
      }
    })
    socket.addEventListener('message', ({ data }) => {
      if (this.socket !== socket || this.stopped || !this.ctx.fiber.isRunning) return
      try {
        if (typeof data !== 'string') throw new TypeError('Invalid SAP frame.')
        const bytes = Buffer.byteLength(data)
        if (bytes > maxFrameBytes) throw new TypeError('SAP frame too large.')
        const frame: unknown = JSON.parse(data)
        if (!frame || typeof frame !== 'object' || !('op' in frame)) throw new TypeError('Invalid SAP frame.')
        const body = 'body' in frame ? frame.body : undefined
        if (frame.op === 4) {
          if (this.service || !body || typeof body !== 'object' || !('sn' in body)
            || typeof body.sn !== 'number' || !Number.isSafeInteger(body.sn) || body.sn < 0 || !('logins' in body)) {
            throw new TypeError('Invalid SAP ready frame.')
          }
          const logins = decodeLogins(body.logins)
          const service = this.service = new SapIM(this.ctx, this.api, this.config.token, logins)
          this.sequence = body.sn
          this.pending = []
          this.pendingBytes = 0
          void this.publish(socket, service)
          clearTimeout(this.handshake)
          this.handshake = undefined
          this.delay = this.config.retryInterval
          this.heartbeat = setInterval(() => {
            if (this.socket !== socket || this.stopped) return
            if (this.awaitingPong) return this.disconnected(socket)
            this.awaitingPong = true
            try { socket.send(JSON.stringify({ op: 1, body: {} })) } catch { this.disconnected(socket) }
          }, heartbeatInterval)
          this.heartbeat.unref()
        } else if (frame.op === 0) {
          if (!this.service || this.sequence === undefined) throw new TypeError('SAP event before ready.')
          const decoded = decodeEvent(body)
          if (decoded.sn <= this.sequence) return
          if (decoded.sn !== this.sequence + 1) throw new TypeError('SAP event sequence gap.')
          this.sequence = decoded.sn
          if (this.pending) {
            this.pendingBytes += bytes
            if (this.pending.length >= maxPendingEvents || this.pendingBytes > maxPendingBytes)
              throw new TypeError('SAP event buffer exceeded.')
            this.service.receive(decoded.type, decoded.event, false)
            this.pending.push({ type: decoded.type, event: decoded.event })
          } else {
            this.service.receive(decoded.type, decoded.event)
          }
        } else if (frame.op === 2) {
          if (!this.service) throw new TypeError('SAP heartbeat before ready.')
          this.awaitingPong = false
        } else if (frame.op === 1) {
          if (!this.service) throw new TypeError('SAP heartbeat before ready.')
          socket.send(JSON.stringify({ op: 2, body: {} }))
        } else {
          throw new TypeError('Unknown SAP frame.')
        }
      } catch {
        this.disconnected(socket)
      }
    })
    socket.addEventListener('error', () => this.disconnected(socket))
    socket.addEventListener('close', event => this.disconnected(socket, event.code === 1008))
  }
}

export default defineComponent({
  name: 'sad:adapter-sap',
  inject: ['std:http'],
  Config,
  apply(ctx, config) {
    const connection = new Connection(ctx, config)
    ctx.effect(() => {
      connection.start()
      return () => connection.stop()
    })
  },
})

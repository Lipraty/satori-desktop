import type { Http } from '@cordisjs/http'
import type * as Wire from './wire.ts'

export const defaultEndpoint = 'http://127.0.0.1:18767/v1'

export interface BridgeConfig {
  endpoint?: string
  token?: string
  wsEndpoint?: string
}

interface BridgeEvents {
  ready(signal: AbortSignal): Promise<boolean>
  open(): void
  message(event: Wire.Event): void
  close(): void
  error(error: Error): void
}

export class BridgeTransport {
  private readonly http: Http
  private readonly endpoint: URL
  private readonly wsEndpoint: URL
  private readonly headers: Record<string, string>
  private controller?: AbortController
  private socket?: WebSocket
  private retry?: NodeJS.Timeout
  private lastEventId?: string

  constructor(http: Http, config: BridgeConfig) {
    this.http = http
    const endpoint = this.endpoint = new URL(config.endpoint ?? defaultEndpoint)
    if (endpoint.pathname === '/') endpoint.pathname = '/v1/'
    if (!endpoint.pathname.endsWith('/')) endpoint.pathname += '/'
    this.wsEndpoint = new URL(config.wsEndpoint ?? 'events/ws', endpoint)
    this.wsEndpoint.protocol = this.wsEndpoint.protocol.replace(/^http/, 'ws')
    this.headers = config.token ? { Authorization: `Bearer ${config.token}` } : {}
  }

  get signal() {
    return this.controller?.signal
  }

  request(path: string, { headers, signal, ...config }: Http.RequestConfig = {}) {
    const lifetime = this.signal
    return this.http(new URL(path, this.endpoint), {
      ...config,
      redirect: 'error',
      headers: { ...this.headers, ...headers },
      signal: lifetime && signal && lifetime !== signal ? AbortSignal.any([lifetime, signal]) : lifetime ?? signal,
    })
  }

  async json<T>(path: string, config?: Http.RequestConfig): Promise<T> {
    const response = await this.request(path, config)
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      const error = new Error(`QQNT bridge ${config?.method ?? 'GET'} ${path.split('/')[0]} failed (${response.status})`)
      throw Object.assign(error, { status: response.status })
    }
    try {
      return await response.json() as T
    } catch {
      // JSON parser errors can include private response text.
      const error = new Error(`QQNT bridge ${config?.method ?? 'GET'} ${path.split('/')[0]} could not decode JSON (${response.status})`)
      throw Object.assign(error, { status: response.status })
    }
  }

  resetEventCursor() {
    this.lastEventId = undefined
  }

  async connect(events: BridgeEvents) {
    this.disconnect()
    const { signal } = this.controller = new AbortController()
    await this.openEvents(signal, events)
  }

  disconnect() {
    this.controller?.abort()
    this.controller = undefined
    clearTimeout(this.retry)
    this.retry = undefined
    this.socket?.close(1000)
    this.socket = undefined
  }

  private async openEvents(signal: AbortSignal, events: BridgeEvents) {
    if (signal.aborted) return
    try {
      const ready = await events.ready(signal)
      if (signal.aborted) return
      if (!ready) return this.scheduleReconnect(signal, events)
      const url = new URL(this.wsEndpoint)
      if (this.lastEventId) url.searchParams.set('lastEventId', this.lastEventId)
      const socket = this.socket = this.http.ws(url, { headers: this.headers })
      socket.addEventListener('open', () => {
        if (!signal.aborted) events.open()
      })
      socket.addEventListener('message', ({ data }) => {
        if (signal.aborted || typeof data !== 'string') return
        let frame: { id?: string, event: Wire.Event }
        try {
          frame = JSON.parse(data)
        } catch {
          return
        }
        if (frame?.id) this.lastEventId = frame.id
        if (frame?.event) events.message(frame.event)
      })
      // std:http handles WebSocket control-frame pings/pongs, not application JSON heartbeats.
      socket.addEventListener('close', () => {
        if (signal.aborted) return
        this.socket = undefined
        events.close()
        this.scheduleReconnect(signal, events)
      })
    } catch (error) {
      if (signal.aborted) return
      events.error(error as Error)
      this.scheduleReconnect(signal, events)
    }
  }

  private scheduleReconnect(signal: AbortSignal, events: BridgeEvents) {
    this.retry = setTimeout(() => { void this.openEvents(signal, events) }, 1000)
    this.retry.unref()
  }
}

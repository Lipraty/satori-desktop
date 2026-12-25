import type { Http } from '@cordisjs/http'
import { WsClient as CoreWsClient, Universal } from '@satorijs/core'
import { setTimeout as sleep } from 'node:timers/promises'
import type { QQNTBot } from './bot.ts'
import type * as QQNT from './types.ts'
import { adaptSession } from './utils.ts'

export class WsClient extends CoreWsClient<QQNTBot> {
  private lastEventId?: string
  readonly pendingRequests = new Set<string>()
  private controller = new AbortController()

  get signal() {
    return this.controller.signal
  }

  async prepare() {
    const { bot } = this
    if (!bot.isActive) throw new Error('QQNT connection stopped.')
    if (this.signal.aborted) this.controller = new AbortController()
    const { signal } = this
    await bot.assets.ready()
    // A pending QR scan is not a connection failure and consumes no retries.
    while (true) {
      const status = await bot.internal.getStatus()
      signal.throwIfAborted()
      const id = status.selfUid || status.selfUin
      if (!status.ready || id !== bot.selfId) {
        this.lastEventId = undefined
        this.pendingRequests.clear()
      }
      if (status.ready && id) {
        const nick = status.login?.uin === status.selfUin && status.login?.nickName
        bot.user = { id, name: nick || status.selfUin }
        try {
          const user = await bot.getUser(id)
          signal.throwIfAborted()
          bot.user = { ...user, id }
        } catch {
          signal.throwIfAborted()
          this.ctx.logger.warn('QQNT login profile unavailable.')
        }
        // Core otherwise only captures the socket on open, after the handshake.
        const options: Http.RequestConfig = { params: { lastEventId: this.lastEventId } }
        return this.socket = bot.http.ws(bot.config.wsEndpoint || 'events/ws', options)
      }
      bot.user = undefined
      bot.status = Universal.Status.CONNECT
      await sleep(1000, undefined, { signal, ref: false })
    }
  }

  accept(socket: Universal.WebSocket) {
    if (this.signal.aborted) return socket.close()
    const { controller } = this
    const receive = ({ data }: Universal.WebSocket.MessageEvent) => {
      let frame: { id?: string; event: QQNT.Event }
      try {
        frame = JSON.parse(data)
      } catch {
        return this.ctx.logger.warn('Invalid QQNT WebSocket frame.')
      }
      try {
        adaptSession(this.bot, frame.event)
      } catch {
        return this.ctx.logger.warn('Failed to decode QQNT event.')
      }
      if (frame.id) this.lastEventId = frame.id
    }
    const close = () => controller.abort()
    socket.addEventListener('message', receive)
    socket.addEventListener('close', close)
    controller.signal.addEventListener('abort', () => {
      socket.removeEventListener('message', receive)
      socket.removeEventListener('close', close)
    }, { once: true })
    this.bot.online()
  }

  async stop() {
    this.controller.abort()
    await super.stop()
  }
}

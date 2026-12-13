import { Bot, Context, Universal } from '@satorijs/core'
import { Buffer } from 'node:buffer'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import z from 'schemastery'
import type {} from '@satoriapp/network'
import type {} from '@satoriapp/ui/server'
import type {} from '../shared/protocol.ts'
import { loginQr, readStatus, refreshQr } from './bridge/login.ts'
import { BridgeTransport, defaultEndpoint, type BridgeConfig } from './bridge/transport.ts'
import type * as Wire from './bridge/wire.ts'
import { CrossgramQqntMessageEncoder, decodeChannel, decodeGuild, decodeMessage, decodeUser } from './messages/codec.ts'
import { conversationPath, fetchMessage, listHistory } from './messages/history.ts'

type AssetKind = 'files' | 'stickers'
const reconnecting: Universal.Status = 4

export class CrossgramQqntBot extends Bot<BridgeConfig> {
  static inject = ['satori', 'std:http']
  static MessageEncoder = CrossgramQqntMessageEncoder
  static Config: z<BridgeConfig> = z.object({
    endpoint: z.string().default(defaultEndpoint).description('QQNT bridge HTTP origin or API endpoint.'),
    token: z.string().role('secret').description('QQNT bridge bearer token.'),
    wsEndpoint: z.string().description('QQNT bridge event WebSocket URL (defaults to the HTTP endpoint’s events/ws).'),
  })

  private readonly bridge: BridgeTransport
  private assetKey?: Buffer

  constructor(ctx: Context, config: BridgeConfig) {
    const bridge = new BridgeTransport(ctx.std.http, config)
    super(ctx, config, 'qqnt')
    this.bridge = bridge

    this.defineInternalRoute('/asset/:kind/:id', async ({ params, method, headers }) => {
      if (method !== 'GET') return new Response(null, { status: 405 })
      const { kind, id } = params
      if (!this.assetKey || (kind !== 'files' && kind !== 'stickers')) return new Response(null, { status: 404 })
      const payload = Buffer.from(id, 'base64url')
      let data: unknown
      try {
        const decipher = createDecipheriv('aes-256-gcm', this.assetKey, payload.subarray(0, 12), { authTagLength: 16 })
        decipher.setAAD(Buffer.from(kind))
        decipher.setAuthTag(payload.subarray(12, 28))
        data = JSON.parse(Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString())
      } catch {
        return new Response(null, { status: 404 })
      }
      const range = headers.get('range')
      return this.bridge.request(`${kind}/asset`, { method: 'POST', data, headers: range ? { range } : undefined })
    })

    ctx.inject(['ui', 'networkLoginQr'], ctx => {
      ctx.ui.entry({
        name: 'qqnt',
        dev: new URL('../ui/index.ts', import.meta.url),
        prod: new URL('../dist/index.js', import.meta.url),
      })
    })
  }

  assetUrl(kind: AssetKind, locator: object) {
    this.assetKey ??= randomBytes(32)
    // Media locators can contain host paths and CDN credentials. Only the bot can unwrap them.
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.assetKey, iv)
    cipher.setAAD(Buffer.from(kind))
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(locator)), cipher.final()])
    return this.getInternalUrl(`/asset/${kind}/${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url')}`)
  }

  getLoginQr() {
    return loginQr(this.bridge)
  }

  refreshLoginQr() {
    return refreshQr(this.bridge)
  }

  private async refreshLogin(signal?: AbortSignal) {
    const status = await readStatus(this.bridge, signal)
    signal?.throwIfAborted()
    if (status.loggedIn === false) {
      const notify = !!this.user && this.status === Universal.Status.OFFLINE
      this.user = undefined
      this.offline()
      // The status setter does not publish changes when the bot was already offline.
      if (notify && this.ctx.satori.bots.some(bot => bot.sn === this.sn)) {
        this.dispatch(this.session({ type: 'login-updated', login: this.toJSON() }))
      }
      return false
    }
    const selfId = status.selfUid ?? status.selfUin
    if (selfId && selfId !== this.selfId) {
      this.bridge.resetEventCursor()
      this.user = { id: selfId, isBot: true }
    }
    if (!status.ready || !selfId) {
      this.offline()
      return false
    }
    return true
  }

  async getLogin() {
    await this.refreshLogin(this.bridge.signal)
    return this.toJSON()
  }

  connect() {
    return this.bridge.connect({
      ready: signal => this.refreshLogin(signal),
      open: () => this.online(),
      message: event => this.dispatchBridgeEvent(event),
      close: () => { this.status = reconnecting },
      error: error => this.offline(error),
    })
  }

  async stop() {
    if (this.isActive) await super.stop()
    else await this.disconnect()
  }

  async disconnect() {
    this.bridge.disconnect()
  }

  private dispatchBridgeEvent(event: Wire.Event) {
    switch (event.type) {
      case 'message':
      case 'message-edit': {
        const message = decodeMessage(this, event.message, event.conversation)
        this.dispatch(this.session({
          type: event.type === 'message' ? 'message-created' : 'message-updated',
          timestamp: message.createdAt, channel: message.channel, guild: message.guild,
          user: message.user, member: message.member, message,
        }))
        break
      }
      case 'message-delete': {
        const channel = decodeChannel(event.conversation)
        const guild = event.conversation.kind === 'group' ? decodeGuild(this, event.conversation) : undefined
        for (const id of event.messageIds) {
          this.dispatch(this.session({
            type: 'message-deleted', timestamp: event.timestamp * 1000, channel, guild, message: { id },
          }))
        }
        break
      }
    }
  }

  async getChannelList(guildId?: string, next?: string): Promise<Universal.List<Universal.Channel>> {
    do {
      const { conversations, nextCursor } = await this.bridge.json<Wire.DialogPage>('dialogs', { params: { cursor: next } })
      if (!guildId) return { data: conversations.map(decodeChannel), next: nextCursor }
      const conversation = conversations.find(item => item.id === guildId && item.kind === 'group')
      if (conversation) return { data: [decodeChannel(conversation)] }
      next = nextCursor
    } while (next)
    return { data: [] }
  }

  async getGuildList(next?: string): Promise<Universal.List<Universal.Guild>> {
    const { conversations, nextCursor } = await this.bridge.json<Wire.DialogPage>('dialogs', { params: { cursor: next } })
    return { data: conversations.filter(item => item.kind === 'group').map(item => decodeGuild(this, item)), next: nextCursor }
  }

  async getChannel(channelId: string) {
    return decodeChannel(await this.bridge.json<Wire.Conversation>(conversationPath(channelId)))
  }

  async getFriendList(next?: string): Promise<Universal.List<Universal.Friend>> {
    const { users, nextCursor } = await this.bridge.json<Wire.ContactPage>('contacts', { params: { cursor: next } })
    return {
      data: users.filter(user => user.id !== this.selfId).map(user => ({ user: decodeUser(this, user) })),
      next: nextCursor,
    }
  }

  async createDirectChannel(userId: string) {
    return decodeChannel(await this.bridge.json<Wire.Conversation>('conversations/resolve', { params: { kind: 'friend', id: userId } }))
  }

  async getMessageList(
    channelId: string, next?: string, direction: Universal.Direction = 'before', limit = 50, order: Universal.Order = 'asc',
  ): Promise<Universal.BidiList<Universal.Message>> {
    const { data, prev, next: continuation } = await listHistory(this.bridge, channelId, next, direction, limit, order)
    return { data: data.map(message => decodeMessage(this, message)), prev, next: continuation }
  }

  async getMessage(channelId: string, messageId: string) {
    return decodeMessage(this, await fetchMessage(this.bridge, channelId, messageId))
  }

  async deleteMessage(channelId: string, messageId: string) {
    await this.bridge.json('messages/delete', { method: 'POST', data: { conversationId: channelId, messageIds: [messageId] } })
  }

  async postMessage(manifest: Wire.SendManifest, body: ReadableStream<Uint8Array> | undefined, signal: AbortSignal) {
    const message = await this.bridge.json<Wire.Message>('messages', {
      method: 'POST', data: body, signal,
      headers: { 'x-qqnt-manifest': Buffer.from(JSON.stringify(manifest)).toString('base64url') },
    })
    return decodeMessage(this, message)
  }

  async loadUpload(src: string, signal: AbortSignal) {
    if (src.startsWith('base64://')) src = `data:application/octet-stream;base64,${src.slice(9)}`
    if (src.startsWith('internal:')) src = `satori:${src.slice(9)}`
    const url = new URL(src)
    const lifetime = this.bridge.signal
    const response = await this.ctx.std.http(url, {
      signal: lifetime ? AbortSignal.any([signal, lifetime]) : signal,
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {})
      const error = new Error(`QQNT attachment could not be loaded (${response.status})`)
      throw Object.assign(error, { status: response.status })
    }
    const length = response.headers.get('content-length')
    // Transparent content decoding can change the byte length on the wire.
    const size = length && !response.headers.has('content-encoding') ? Number(length) : undefined
    return {
      name: url.protocol.startsWith('http') ? decodeURIComponent(url.pathname.split('/').at(-1)!) : undefined,
      mimeType: response.headers.get('content-type')?.split(';')[0],
      size, body: response.body,
    }
  }
}

export default CrossgramQqntBot

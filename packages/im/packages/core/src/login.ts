import type { Universal as U } from '@satoriapp/protocol'
import { type Bot, Universal as SP } from '@satorijs/core'
import type { IMService, LoginMethods } from './index.ts'
import { search } from './model.ts'
import { type Keys, type Query, request } from './sap.ts'
import type { Fields, Input, Point, Query as Selection } from './span.ts'

export interface Login extends LoginMethods {}

export class Login {
  private readonly im: IMService
  private readonly platform: string
  private readonly selfId: string

  constructor(im: IMService, bot: Bot) {
    this.im = im
    this.platform = bot.platform!
    this.selfId = bot.selfId
  }

  // A running adapter can switch accounts. Never follow it to another Login.
  private get bot() {
    return this.im.bot(this.platform, this.selfId)
  }

  static {
    for (const [route, { name }] of Object.entries(SP.Methods)) {
      if (name in this.prototype) continue
      Reflect.set(this.prototype, name, async function (this: Login, ...args: unknown[]) {
        const bot = this.bot
        const method = Reflect.get(bot, name)
        if (!method) throw new Error(`Unsupported operation: ${route}`)
        return Reflect.apply(method, bot, args)
      })
    }
  }

  private plane(kind: string, keys: Keys) {
    this.im.assertActive()
    return this.im.space.resolve(kind, this.platform, { ...keys, login: this.selfId })
  }

  private page(kind: string, data: object[], keys: Keys): Input {
    return {
      domain: this.platform, time: Date.now(), owner: 'login', addresses: keys,
      roles: { login: this.bot.toJSON(), [kind]: data },
    }
  }

  private async remote(kind: string, op: 'get' | 'list') {
    const resource = this.im.sap.schema[kind].wire?.resource
    if (!resource) return
    const route = `${resource}.${op}`
    const method = this.im.methods[route]
    const bot = this.bot
    if (!method || typeof Reflect.get(bot, method.name) !== 'function') return
    // Bot.supports only knows the upstream method table, not instance extensions.
    if (!Object.hasOwn(SP.Methods, route) || await bot.supports(route)) return method
  }

  // Only the next token of this request proves the seam with its previous page.
  private async sync(kind: string, method: U.Method, keys: Keys, limit: number, selection?: Selection) {
    let next: string | undefined, anchor: Point | undefined
    do {
      const { result, addresses } = await request<U.List<object>>(this.bot, method, keys, { next, limit, direction: 'before', order: 'asc' })
      next = result.next
      const lists = await this.im.receive({ ...this.page(kind, result.data, addresses), fragments: [{ role: kind, more: !!next, anchor }] })
      anchor = lists.get(kind)![0] ?? anchor
      if (selection && anchor?.span.select(selection, anchor.value.seq).covered) break
    } while (next)
  }

  async get(kind: string, id: string, keys: Keys = {}) {
    const method = this.bot.isActive && !this.plane(kind, keys)?.has(id) && await this.remote(kind, 'get')
    if (method) {
      const { key, links } = this.im.sap.schema[kind]
      const address = { ...keys, [links?.[key] ?? kind]: id }
      const { result, addresses } = await request<object>(this.bot, method, address)
      await this.im.receive(this.page(kind, [result], addresses))
    }
    return this.im.space.get(() => this.plane(kind, keys), id)
  }

  async list(kind: string, keys: Keys = {}, query: Query = {}) {
    const { order } = this.im.sap.schema[kind]
    const selection = { cursor: query.next, side: query.direction, limit: query.limit, reverse: query.order === 'desc', filter: keys }
    const current = () => this.plane(kind, keys)
    const method = this.bot.isActive && (!order || !current()?.select(selection).covered) && await this.remote(kind, 'list')
    if (method && !order) {
      const { result, addresses } = await request<U.List<object>>(this.bot, method, keys, query)
      const lists = await this.im.receive({ ...this.page(kind, result.data, addresses), fragments: [{ role: kind }] })
      return this.im.space.query(get => {
        const rows = current()?.where(keys, lists.get(kind)) ?? []
        return { data: rows.map(get), next: result.next }
      })
    }
    if (method) await this.sync(kind, method, keys, query.limit ?? 50, selection)
    if (kind === 'message' && current()) {
      await this.im.receive({ domain: this.platform, time: Date.now(), owner: 'login', addresses: keys,
        roles: { login: this.bot.toJSON(), conversation: { hidden: false } } })
    }
    const result = await this.im.space.list(current, selection)
    return { data: result.data, next: result.next?.toString(), prev: result.prev?.toString() }
  }

  private room(id: string) {
    const channel = this.plane('channel', {})?.get(id)
    if (!channel || channel.value.deleted) throw new Error('Channel not found')
    return channel
  }

  private dispatch(type: 'message-read' | 'conversation-updated', fields: Fields) {
    const bot = this.bot
    bot.dispatch(bot.session({ type, ...fields }))
    // internal/session has already started the write; dispatch itself returns void.
    return this.im.flush()
  }

  async syncMessages(id: string, limit = 50) {
    const method = this.bot.isActive && await this.remote('message', 'list')
    if (!method) throw new Error('Message synchronization is unavailable')
    await this.sync('message', method, { channel: id }, limit)
  }

  async deleteMessage(id: string, messageId: string) {
    const row = this.plane('message', { channel: id })?.get(messageId)
    await this.bot.deleteMessage(id, messageId)
    if (!row || row.value.deleted || this.plane('message', { channel: id }) !== row.span) return
    await this.im.receive({ ...this.page('message', [{ id: messageId }], { channel: id }), actions: { message: 'close' } })
  }

  async readMessage(id: string, seq: string) {
    const channel = this.room(id)
    const read = BigInt(seq) > BigInt(channel.fields.read as string ?? -1) ? seq : channel.fields.read as string
    await this.dispatch('message-read', { channel: { id, read } })
  }

  async updateConversation(id: string, update: Partial<Pick<U.Conversation, 'pinned' | 'hidden'>>) {
    this.room(id)
    await this.dispatch('conversation-updated', { channel: { id }, conversation: update })
    return this.im.space.query(get => this.im.conversation(this.plane('conversation', {})!.get(id)!, get))
  }

  async searchEvent(query: object, next?: string, limit?: number) {
    const { im, platform, selfId } = this
    im.assertActive()
    const source = im.space.span('login', platform).get(selfId)
    if (!source) return { data: [] }
    await im.flush()
    im.assertActive()
    const result = await search(im.source.database, im.space.schema, source.uid!, query, next, limit,
      (event, rows, bindings) => im.event(event, rows, bindings))
    im.assertActive()
    return result as unknown as U.List<U.Event & Fields>
  }
}

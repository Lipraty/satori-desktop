import { Universal as U } from '@satoriapp/protocol'
import type { Bot, Session } from '@satorijs/core'
import { Context, Service, symbols } from 'cordis'
import { Login } from './login.ts'
import { defineTables, persist, restore } from './model.ts'
import { protocol, reads, type Schema, session } from './sap.ts'
import { parseSeq } from './sequence.ts'
import { type Fields, type Input, type Observation, Point, projectEvent, type Span, type SpanZ } from './span.ts'
import type { accountMethods } from './wire.ts'

export type { Definition, Query, Schema } from './sap.ts'

type AccountMethods = Pick<U.Methods, typeof accountMethods[number]>
// SP also declares Bot conveniences that have no protocol method.
export type LoginMethods = Omit<U.Methods, keyof AccountMethods | `get${string}Iter` | 'sendMessage' | 'sendPrivateMessage' | 'updateCommands'>

export interface IM extends AccountMethods {
  readonly account?: Context['bots']
  login(platform: string, selfId: string): LoginMethods
}

declare module 'cordis' {
  interface Context {
    im: IM
  }
  interface Events {
    'im/event'(event: U.Event): void
    'message-read'(session: Session): void
    'conversation-updated'(session: Session): void
  }
}

declare module '@satorijs/protocol' {
  interface Event {
    conversation?: U.Conversation
  }
  interface Channel extends U.Resource, Pick<U.Channel, 'read'> {}
  interface Message extends U.Resource, Partial<Pick<U.Message, 'seq' | 'syncFlag' | 'dead'>> {}
  interface User extends U.Resource {}
  interface Friend extends U.Resource {}
  interface Guild extends U.Resource {}
  interface GuildMember extends U.Resource {}
  interface GuildRole extends U.Resource {}
}

export class IMService extends Service implements IM {
  static inject = ['satori', 'database']
  readonly sap: ReturnType<typeof protocol>
  readonly methods: Record<string, U.Method>
  space!: SpanZ
  readonly source: Context
  private readonly Login = class extends Login {}
  private writing?: Promise<void>

  constructor(ctx: Context, config: { resources?: Schema, methods?: Record<string, U.Method> } = {}) {
    super(ctx, 'im')
    this.source = ctx
    this.sap = protocol(config.resources)
    this.methods = { ...U.Methods, ...config.methods }
    reads(this.Login.prototype, this.sap.schema, this.methods)
  }

  async *[Service.init]() {
    const db = this.ctx.database
    defineTables(db)
    await db.prepared()
    this.space = await restore(db, this.sap.schema)
    await this.previews(this.space.spans.keys())
    yield () => this.flush()
    this.ctx.on('internal/session', input => {
      if (input.type === 'internal' || !this.owns(input.bot)) return
      const event = input.toJSON()
      const fact = session(this.sap, event)
      // Login status can change before the platform supplies a user identity.
      if (!event.login.user) {
        if (event.type.startsWith('login-')) this.ctx.emit(this, 'im/event', fact.event as unknown as U.Event)
        return
      }
      if (event.type === 'message-created') fact.roles.conversation = { channel: event.message?.channel, hidden: false }
      return this.receive(fact, input)
    })
  }

  assertActive() {
    const im = this.source.get('im')
    if (!(im instanceof IMService) || im.space !== this.space) throw new Error('IM service is not active')
  }

  // Discovery and explicit reading cover prefixes of the same axis. The new
  // coordinate belongs to this cut, not a subsequent notification.
  receive(input: Input, source?: Session) {
    this.assertActive()
    const { before, owner, event, lists } = this.space.write(input)
    const channels = new Set<Point>()
    for (const [row, old] of before) {
      if (row.span.kind === 'conversation') channels.add(row.fields.channel as Point)
      if (row.span.kind === 'channel' && row.value.deleted) channels.add(row)
      if (row.span.kind !== 'message') continue
      const channel = row.span.scope as Point
      channels.add(channel)
      if (old && !(old instanceof Point) || row.value.deleted) continue
      if (!owner || row.fields.user !== owner.fields.user) continue
      const position = row.value.seq!
      if (position > BigInt(channel.fields.read as string ?? -1)) {
        channel.update(before, { fields: { ...channel.fields, read: String(position) } })
      }
    }
    const ready = this.previews(channels)
    const written = this.flush()
    // Bot.dispatch emits the named event immediately after internal/session.
    if (event && source) {
      const projected = this.event(event)
      const { elements, quote } = source
      for (const [name, field] of Object.entries(event.fields)) {
        if (event.sources.has(field as Fields)) Reflect.set(source.event, name, structuredClone(projected[name]))
      }
      if (elements) {
        source.elements = elements
        source.quote = quote
      }
      this.ctx.emit(this, 'im/event', projected as unknown as U.Event)
    }
    return Promise.all([written, ready]).then(() => lists)
  }

  flush(): Promise<void> {
    if (this.writing) return this.writing
    if (!this.space.pending.length) return Promise.resolve()
    const { database } = this.source
    const { space } = this
    return this.writing = Promise.resolve().then(async () => {
      try {
        while (space.pending.length) await persist(database, space)
      } finally {
        this.writing = undefined
      }
    })
  }

  get account() {
    this.assertActive()
    return this.source.bots
  }

  private get bots() {
    this.assertActive()
    return this.source.bots.filter(bot => this.owns(bot))
  }

  // A Bot reached through a Session or ctx.bots may be traced through several callers.
  private owns(bot: Bot) {
    let original: Bot | undefined
    while ((original = Reflect.get(bot, symbols.original))) bot = original
    return this[Context.filter](bot.ctx)
  }

  async getLoginList(): Promise<U.List<U.Login>> {
    return { data: this.bots.map(bot => bot.toJSON()) }
  }

  private unread(channel: Point, history?: Iterable<Point>) {
    const read = BigInt(channel.fields.read as string ?? -1)
    if (!history) return this.space.span('message', channel).countAfter(read)
    let count = 0
    for (const row of history) {
      if (row.span.scope === channel && row.span.kind === 'message' && !row.value.deleted && row.value.seq! > read) count++
    }
    return count
  }

  event(event: Observation, history?: Iterable<Point>, bindings?: Map<object, Point>) {
    const result = projectEvent(event, true, bindings)
    const conversation = event.sources.get(event.fields.conversation as Fields)
    if (conversation) (result.conversation as Fields).unread = this.unread(conversation.fields.channel as Point, history)
    return result
  }

  private visible(row?: Point) {
    if (!row || row.value.deleted || row.fields.hidden) return
    const channel = row.fields.channel as Point
    if (!channel.value.deleted) return channel
  }

  private previews(channels: Iterable<string | Point>) {
    const anchors = new Map<Span, Point | undefined>()
    for (const channel of channels) {
      const span = this.space.spans.get(channel)?.get('message')
      if (!span || typeof channel === 'string') continue
      const view = this.space.spans.get(channel.span.scope)?.get('conversation')?.get(channel.key)
      anchors.set(span, this.visible(view) === channel ? span.time.at(-1) : undefined)
    }
    return this.space.retain(anchors)
  }

  conversation(row: Point, get: (row: Point) => Fields) {
    const channel = row.fields.channel as Point
    const result = { ...get(row), unread: this.unread(channel) } as U.Conversation
    const guild = channel.fields.guild as Point | undefined
    if (guild && !guild.value.deleted) result.guild = get(guild) as unknown as U.Guild
    const latest = this.space.span('message', channel).time.at(-1)
    if (latest) {
      result.message = get(latest) as unknown as U.Message
      result.user = result.message.user
    }
    return result
  }

  getConversationList(): Promise<U.List<U.Conversation>> {
    return this.space.query(get => {
      const data: U.Conversation[] = []
      for (const bot of this.bots) {
        const owner = this.space.span('login', bot.platform!).get(bot.selfId)
        if (!owner) continue
        for (const row of this.space.span('conversation', owner).values()) {
          if (this.visible(row)) data.push(this.conversation(row, get))
        }
      }
      const time = ({ message }: U.Conversation) => message
        ? message.createdAt ?? message.timestamp ?? parseSeq(BigInt(message.seq)).timestamp : -1
      data.sort((a, b) => Number(b.pinned) - Number(a.pinned) || time(b) - time(a))
      return { data }
    })
  }

  bot(platform: string, selfId: string) {
    this.assertActive()
    const bot = this.source.bots.find(bot => bot.platform === platform && bot.user && bot.user.id === selfId && this.owns(bot))
    if (!bot) throw new Error('Login not found')
    return bot
  }

  login(platform: string, selfId: string): LoginMethods {
    return new this.Login(this, this.bot(platform, selfId))
  }
}

export default IMService

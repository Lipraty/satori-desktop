import {
  Account as BaseAccount,
  SapError,
  type Channel,
  type ImLogin,
  type ImMessage,
  type LoginIdentity,
} from '@satoriapp/protocol'
import { Universal as SP } from '@satorijs/core'
import type IMServer from './index.ts'
import { createDirectChannel, refreshConversations, type ChannelKey } from './conversation.ts'
import { invoke, type ImSession } from './satori.ts'
import { expose } from './message/index.ts'
import { cursor } from './message/sequence.ts'
import type { Side, Span } from './message/span.ts'

export class Account extends BaseAccount<Login> {
  private readonly im: IMServer

  constructor(im: IMServer) {
    super()
    this.im = im
  }

  async updateLogin({ type, login: source }: ImSession) {
    const { platform, user: self, sn, status, adapter, features, hidden } = source
    const { im, logins } = this
    const previous = logins.find((item) => item.source && 'sn' in item.source && item.source.sn === sn)
    if (
      previous &&
      (type === 'login-removed' || previous.user.id !== self?.id || previous.platform !== platform)
    ) {
      previous.source = undefined
      previous.status = 0
      previous.reset()
      im.dispatch('login-updated', { login: previous.toJSON() })
      await refreshConversations(previous)
    }

    if (!platform || !self?.id || type === 'login-removed') return
    const bot = im.ctx.bots.find((item) => item.sn === sn)
    if (!bot) return
    const known = logins[bot.sid as `${string}:${string}`]
    const login = known ?? this.bind(new Login(im, platform, self))
    const reconnect = login !== previous || status !== login.status
    Object.assign(login.user, self)
    Object.assign(login, { source: bot, status, adapter, features, hidden })
    if (reconnect) login.reset()

    im.dispatch(known ? 'login-updated' : 'login-added', { login: login.toJSON() })
    await im.saveLogin(login)
    await refreshConversations(login, reconnect && status === 1)
  }
}

export type Source = Partial<SP.Methods> & {
  status: SP.Status
  getConversationList?(next?: string): Promise<SP.List<Channel>>
}
type Query = Exclude<Extract<keyof ImLogin, `get${string}`>, 'getMessageList'>
export interface Login extends SP.Login, Pick<SP.Methods, Query> {
  platform: string
  user: SP.User
}
export class Login {
  readonly im: IMServer
  readonly identity: LoginIdentity
  readonly channels = new Map<string, Span>()
  // Continuations belong to this adapter connection, not to the stored interval.
  private readonly cursors = new Map<string, string | null>()
  readonly pending = new Map<string, Promise<void>>()
  source?: Source
  revision = 0

  constructor(im: IMServer, platform: string, user: SP.User) {
    this.im = im
    this.identity = { platform, selfId: user.id }
    Object.assign(this, {
      platform,
      user,
      sn: im.account.logins.length + 1,
      status: 0,
      adapter: platform,
      features: [],
    })
  }

  get sid() {
    return `${this.platform}:${this.user.id}`
  }

  toJSON() {
    const { sn, platform, status, adapter, features, user, hidden } = this
    return { sn, platform, status, adapter, features: [...features], user: { ...user }, hidden }
  }

  key(channelId: string) {
    if (!channelId) throw new SapError('invalid_request')
    return { ...this.identity, channelId }
  }

  reset() {
    this.revision++
    this.channels.clear()
    this.cursors.clear()
    // A dead adapter may never settle its requests. Only local writes cross reconnects.
    for (const key of this.pending.keys()) {
      if (!key.startsWith('write:')) this.pending.delete(key)
    }
  }

  // Platform calls cannot own the write queue: an echo may precede the response.
  queue<T>(lane: 'send' | 'write' | 'list', id: string, run: () => Promise<T>) {
    const key = `${lane}:${id}`
    const revision = this.revision
    const task = (this.pending.get(key) ?? Promise.resolve()).then(() => {
      if (lane !== 'write' && revision !== this.revision) throw new SapError('offline')
      return run()
    })
    const release = () => {
      if (this.pending.get(key) === done) this.pending.delete(key)
    }
    const done = task.then(release, release)
    this.pending.set(key, done)
    return task
  }

  createDirectChannel(id: string, guild?: string) {
    return createDirectChannel(this, id, guild)
  }

  async pinConversation(id: string, pinned: boolean) {
    const key = this.key(id)
    await this.im.pinConversation(key, pinned)
    await this.im.publish(key)
  }

  createUpload(...files: Blob[]) {
    return invoke(this, 'createUpload', ...files)
  }

  createMessage(id: string, content: Parameters<SP.Methods['createMessage']>[1]) {
    return this.queue('send', id, async () => {
      if (!id) throw new SapError('invalid_request')
      if (this.status !== 1) throw new SapError('offline')
      const login = this.toJSON()
      const saved: ImMessage[] = []
      try {
        const result = await invoke(this, 'createMessage', id, content)
        for (const message of result) {
          if (!message.id) continue
          const item = await this.im.session({
            type: 'message-created',
            login,
            user: login.user,
            timestamp: Date.now(),
            channel: { ...message.channel, id } as Channel,
            message,
          })
          if (item) saved.push(item)
        }
        if (saved.length && saved.length === result.length) return saved
      } catch (error) {
        if (error instanceof SapError && error.code === 'unsupported') throw error
      }
      throw new SapError('send_unconfirmed')
    })
  }

  getMessageList(id: string, next?: string, direction: SP.Direction = 'before', limit = 50, order: SP.Order = 'asc') {
    return this.queue('list', id, async () => {
      const key = this.key(id)
      const seq = next == null ? undefined : cursor(next)
      limit = Math.min(200, Math.max(1, limit))
      if (direction !== 'before' && seq == null) throw new SapError('invalid_cursor')
      if (direction !== 'around') return this.page(key, direction, seq, limit, order)

      const older = await this.page(key, 'before', seq, Math.floor(limit / 2), 'asc')
      const pivot = this.channels.get(id)?.message(seq!)
      if (!pivot) throw new SapError('invalid_cursor')
      const newer = await this.page(key, 'after', seq, limit - older.data.length - Number(!pivot.dead), 'asc')
      const data = older.data
      if (!pivot.dead) data.push(expose(pivot))
      data.push(...newer.data)
      if (order === 'desc') data.reverse()
      return { data, prev: older.next, next: newer.next, error: older.error ?? newer.error }
    })
  }

  private async page(key: ChannelKey, side: Side, pivot: bigint | undefined, limit: number, order: SP.Order) {
    const { channelId } = key
    const { revision } = this
    const from = this.features.includes('message.list.from')
    const checked = new Set<bigint>()
    let online = this.status === 1 && !!this.source?.getMessageList
    let error: string | undefined
    let attempts = 0
    let start = pivot
    let skip = false

    while (true) {
      await this.pending.get(`write:${channelId}`)
      if (revision !== this.revision) throw new SapError('offline')
      const head = this.channels.get(channelId)
      let span = start == null ? head : head?.find(start)
      if (!span || (start == null && !span.end)) span = await this.im.loadSpan(this, key, side, start, limit)
      if (revision !== this.revision) throw new SapError('offline')

      // The head of a cold database is not proof that the login missed nothing.
      const cold = !attempts && !head?.current
      const covered = span && span.live === span.back && span.data.length >= limit
      let source: Span | undefined
      let direction = side
      if (!(online && pivot == null && cold && !covered)) {
        if (!span) return { data: [], error, next: undefined }
        const page = span.read(side, skip ? undefined : start, limit)
        if (order === 'desc') page.data.reverse()
        if (page.next != null) return { data: page.data.map(expose), next: String(page.next), error }

        const edge = span.edge(side)
        const adjacent = side === 'before' ? span.prev : span.next
        const exhausted = side === 'before' ? span.start : span.end
        const more = page.data.length < limit
        if (more && !exhausted && !checked.has(edge.seq)) {
          checked.add(edge.seq)
          await this.im.loadSpan(this, key, side, edge.seq, limit)
          continue
        }

        const token = this.cursors.get(`${side}:${edge.uid}`)
        if (token || (token === undefined && from)) source = span
        const replay = !from && token === undefined && pivot != null
        if (replay) {
          direction = 'before'
          source = span.next
          while (source && !this.cursors.get(`before:${source.data[0].uid}`)) source = source.next
        }
        const gap = online && (source || (replay && cold))
        if (!more || !gap || attempts >= 6) {
          if (gap && more) error = 'History is incomplete. Please try again.'
          if (!page.data.length && adjacent && !gap && limit) {
            start = adjacent.edge(side === 'before' ? 'after' : 'before').seq
            skip = true
            continue
          }
          const next = error && pivot != null ? pivot : adjacent || gap || !exhausted ? edge.seq : undefined
          return { data: page.data.map(expose), next: next == null ? undefined : String(next), error }
        }
      }
      try {
        let continuation: string | undefined
        do {
          if (++attempts > 6) throw new SapError('unavailable')
          continuation = await this.fetchPage(key, direction, limit, source, continuation)
          if (revision !== this.revision) throw new SapError('offline')
        } while (continuation)
        const latest = this.channels.get(channelId)
        if (!source && latest) {
          latest.current = true
          if (pivot == null) latest.end = true
        }
      } catch (cause) {
        online = false
        if (!(cause instanceof SapError && cause.code === 'unsupported')) error = 'History is incomplete. Please try again.'
      }
    }
  }

  private async fetchPage(key: ChannelKey, side: Side, limit: number, span?: Span, continuation?: string) {
    const anchor = span?.edge(side)
    const cursorKey = `${side}:${anchor?.uid}`
    const token = anchor ? this.cursors.get(cursorKey) ?? anchor.id : continuation
    const page = await invoke(this, 'getMessageList', key.channelId, token, side, limit, 'asc')
    const next = side === 'before' ? (page.next ?? page.prev) : (page.prev ?? page.next)
    if (token && next === token) throw new SapError('unavailable')
    if (!page.data.length) {
      // No message exists yet to carry an opaque continuation.
      if (!anchor) return next
      this.cursors.set(cursorKey, next ?? null)
      return
    }
    const input = page.data.map(message => this.im.project({ message }).message!)
    const data = await this.im.ingest(this, key, input, undefined, anchor && { side, seq: anchor.seq })
    const far = side === 'before' ? data[0] : data.at(-1)!
    if (anchor) this.cursors.delete(cursorKey)
    this.cursors.set(`${side}:${far.uid}`, next ?? null)
  }

  readMessage(id: string, value: string) {
    return this.im.readMessage(this, this.key(id), value)
  }

  async deleteMessage(channelId: string, id: string) {
    if (!channelId || !id) throw new SapError('invalid_request')
    const login = this.toJSON()
    await invoke(this, 'deleteMessage', channelId, id)
    await this.im.session({
      type: 'message-deleted',
      timestamp: Date.now(),
      login,
      operator: login.user,
      channel: { id: channelId } as Channel,
      message: { id },
    })
  }

  async hideMessage(channelId: string, id: string) {
    if (!id) throw new SapError('invalid_request')
    await this.im.removeMessage(this, this.key(channelId), id)
  }
}

const queries = {
  'user.get': 'user',
  'friend.list': 'friend',
  'guild.get': 'guild',
  'guild.list': 'guild',
  'guild.member.get': 'member',
  'guild.member.list': 'member',
  'channel.get': 'channel',
  'channel.list': 'channel',
} as const
for (const [action, kind] of Object.entries(queries)) {
  const method = SP.Methods[action].name as Query
  const single = action.endsWith('.get')
  Object.defineProperty(Login.prototype, method, {
    async value(this: Login, ...args: Parameters<SP.Methods[Query]>) {
      if (this.status !== 1 && single) return this.im.query(this.identity, kind, args)
      const result = await invoke(this, method, ...args)
      const data = await this.im.query(this.identity, kind, args, result)
      if (action === 'channel.get') await this.im.publish(this.key(args[0]!))
      return data
    },
  })
}

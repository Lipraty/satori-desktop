import { isDeepStrictEqual } from 'node:util'
import { HttpError } from '@cordisjs/http'
import { resolveLogin, SapError, type Channel, type Event, type IdentifiedLogin, type List, type Login, type LoginIdentity, type User } from '@satoriapp/protocol'
import type { Bot } from '@satorijs/core'
import { Context, symbols } from 'cordis'
import type { Conversations } from './conversations.ts'
import type { Dispatch, LoginSelector } from './index.ts'
import type { HistorySource } from './timeline/history.ts'

// Satori exports ambient const enums, not runtime enum objects.
const online: Login['status'] = 1
const offline: Login['status'] = 0

export function unsupported(error: unknown) {
  return HttpError.is(error) && [404, 405, 501].includes(error.response?.status ?? 0)
}

function original(bot: Bot): Bot {
  // The same Bot is traced through different Cordis use sites.
  return Reflect.get(bot, symbols.original) ?? bot
}

function publicUser({ id, name, avatar, nick, discriminator, isBot }: User): User {
  return { id, name, avatar, nick, discriminator, isBot }
}

function snapshot(bot: Bot): Login {
  const { sn, status, platform, user, features, hidden } = bot
  return { sn, status, platform, adapter: bot.adapterName, features: [...features], hidden,
    ...(user && { user: publicUser(user) }) }
}

function identified(login: Login): login is Login & IdentifiedLogin {
  return !!login.platform && !!login.user?.id
}

function key({ platform, selfId }: LoginIdentity) {
  return JSON.stringify([platform, selfId])
}

async function* pages<T>(list: (cursor?: string) => Promise<List<T>>, active: () => boolean) {
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    let result: List<T>
    try { result = await list(cursor) } catch (error) {
      if (unsupported(error)) return
      throw error
    }
    for (const item of result.data) {
      if (!active()) return
      yield item
    }
    cursor = result.next
    if (!cursor || seen.has(cursor)) return
    seen.add(cursor)
  } while (active())
}

export class Logins {
  private readonly current = new Map<number, Login>()
  private readonly sources = new Map<string, Bot>()
  private readonly histories = new Map<string, HistorySource>()
  private readonly ctx: Context
  private readonly dispatch: Dispatch

  constructor(ctx: Context, dispatch: Dispatch) {
    this.ctx = ctx
    this.dispatch = dispatch
  }

  list() {
    return [...this.current.values()]
  }

  resolve(selector: LoginSelector): LoginIdentity {
    return resolveLogin(selector, this.current.values())
  }

  identify(row: LoginIdentity & { selfName?: string }): IdentifiedLogin {
    const bot = this.source(row)
    const login = bot && this.current.get(bot.sn)
    if (login && identified(login)) return login
    return { platform: row.platform, user: { id: row.selfId, name: row.selfName }, status: offline }
  }

  source(identity: LoginIdentity) {
    return this.sources.get(key(identity))
  }

  history(identity: LoginIdentity) {
    return this.histories.get(key(identity))
  }

  active(bot: Bot) {
    return this.ctx.fiber.isRunning && bot.status === online && !!bot.platform && !!bot.user
      && this.source({ platform: bot.platform, selfId: bot.user.id }) === bot
  }

  require(identity: LoginIdentity) {
    const bot = this.source(identity)
    if (!bot || !this.active(bot)) throw new SapError('offline')
    return bot
  }

  login(bot: Bot) {
    const login = this.current.get(bot.sn)
    if (!login || !identified(login)) throw new SapError('unknown_login')
    return login
  }

  start(conversations: Conversations, receive: (login: IdentifiedLogin, event: Event) => Promise<void>) {
    const ctx = this.ctx
    const owns = (bot: Bot) => bot.ctx[Context.isolate].satori === ctx[Context.isolate].satori
    const report = (error: unknown) => { if (ctx.fiber.isRunning) ctx.logger.error(error) }
    const update = (bot: Bot, removed = false) => {
      if (!ctx.fiber.isRunning || !owns(bot)) return
      const previous = this.current.get(bot.sn)
      const login = removed ? undefined : snapshot(bot)
      if (isDeepStrictEqual(previous, login)) return
      if (previous && identified(previous) && (previous.platform !== login?.platform || previous.user.id !== login?.user?.id)) {
        const old = this.resolve(previous)
        if (this.source(old) === bot) {
          this.sources.delete(key(old))
          this.histories.delete(key(old))
        }
        void conversations.loginChanged(old).catch(report)
      }
      if (!login) {
        this.current.delete(bot.sn)
        this.dispatch('login-removed', { login: previous! })
        return
      }
      this.current.set(bot.sn, login)
      if (identified(login)) {
        const identity = this.resolve(login)
        const id = key(identity)
        const connected = this.sources.get(id) === bot && previous?.status === online
        this.sources.set(id, bot)
        void conversations.loginChanged(identity).catch(report)
        if (login.status !== online) this.histories.delete(id)
        if (login.status === online && !connected) {
          if (bot.getMessageList) {
            // A reconnect invalidates continuation cursors, not the stored timeline.
            const source: HistorySource = {
              getMessageList: bot.getMessageList.bind(bot),
              get features() { return bot.features },
              active: () => this.active(bot) && this.histories.get(id) === source,
            }
            this.histories.set(id, source)
          }
          // Gateway bots finish assigning their adapter after the initial status event.
          void Promise.resolve().then(() => this.discover(bot, login, conversations)).catch(report)
        }
      }
      this.dispatch(previous ? 'login-updated' : 'login-added', { login })
    }
    for (const event of ['login-added', 'login-updated', 'login-removed'] as const) {
      ctx.on(event, session => {
        const bot = original(session.bot)
        queueMicrotask(() => update(bot, event === 'login-removed'))
      })
    }
    for (const event of ['message-created', 'message-updated', 'message-deleted'] as const) {
      ctx.on(event, session => {
        const bot = original(session.bot)
        if (!owns(bot) || !bot.user?.id || !bot.platform) return
        const identity = { platform: bot.platform, selfId: bot.user.id }
        // A platform may drain buffered messages in the same turn that it goes online.
        if (this.source(identity) !== bot && ctx.satori.bots.some(item => original(item) === bot)) update(bot)
        if (this.source(identity) !== bot) return
        void receive(this.login(bot), session.event).catch(report)
      })
    }
    for (const bot of ctx.satori.bots) update(original(bot))
  }

  private async discover(bot: Bot, login: IdentifiedLogin, conversations: Conversations) {
    const active = () => this.active(bot) && login.platform === bot.platform && login.user.id === bot.user?.id
    if (!active() || !bot.getChannelList) return
    const channels = (guild: string) => pages<Channel>(cursor => bot.getChannelList(guild, cursor), active)
    if (bot.getGuildList) {
      try {
        for await (const guild of pages(cursor => bot.getGuildList(cursor), active)) {
          for await (const channel of channels(guild.id)) await conversations.remember(login, channel, guild.name)
        }
      } catch (error) {
        if (active()) this.ctx.logger.warn('Could not list guild channels: %o', error)
      }
    }
    if (!active()) return
    try {
      for await (const channel of channels('')) {
        if (channel.type === 1) await conversations.remember(login, channel)
      }
    } finally {
      if (active()) await conversations.flush()
    }
  }
}

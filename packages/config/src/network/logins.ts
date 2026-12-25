import { isDeepStrictEqual } from 'node:util'
import { Spec } from '@cordisjs/spec'
import type { Bot } from '@satorijs/core'
import { symbols, type Context } from 'cordis'
import type { NetworkLogin } from '../../shared/protocol.ts'

function account({ id, name, nick, avatar }: NonNullable<Bot['user']>) {
  return { id, name: nick || name, avatar }
}

export function* networkBots(ctx: Context) {
  for (let bot of ctx.get('satori')?.bots ?? []) {
    if (bot.hidden) continue
    let original: Bot | undefined
    while (original = Reflect.get(bot, symbols.original)) bot = original
    yield { bot, owner: bot.ctx[Spec.key]?.config }
  }
}

export function onNetworkBotsChanged(ctx: Context, changed: () => void) {
  const listeners = (['login-added', 'login-updated', 'login-removed'] as const)
    .map(name => ctx.on(name, changed, { global: true }))
  return () => { for (const dispose of listeners) dispose() }
}

export function projectAdapterLogins(ctx: Context) {
  async function snapshot(): Promise<NetworkLogin[]> {
    const logins: NetworkLogin[] = []
    for (const { bot, owner } of networkBots(ctx)) {
      const { sn, platform, status, user } = bot
      const login = { sn, platform: platform ?? '', status, user: user && account(user) }
      if (platform === 'im') logins.unshift({ ...login, native: true })
      else logins.push({ ...login, adapter_id: owner?.id })
    }
    return logins
  }

  async function* watch(signal: AbortSignal) {
    const { stream } = await import('@satoriapp/rpc')
    let previous: NetworkLogin[] | undefined
    // Read after dispatch: a gateway can announce a bot during its construction.
    for await (const _ of stream<void>(signal, publish => {
      const changed = () => publish()
      const stop = ctx.on('internal/service', name => { if (name === 'satori') changed() }, { global: true })
      const stopBots = onNetworkBotsChanged(ctx, changed)
      publish()
      return () => { stop(); stopBots() }
    })) {
      const next = await snapshot()
      if (isDeepStrictEqual(previous, next)) continue
      previous = next
      yield next
    }
    return previous ?? []
  }

  ctx.rpc.handle('adapter.logins', function (params) {
    return params?.watch ? watch(this.signal) : snapshot()
  }, 'local')
}

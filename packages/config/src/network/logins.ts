import { isDeepStrictEqual } from 'node:util'
import { Spec } from '@cordisjs/spec'
import type { Bot } from '@satorijs/core'
import { symbols, type Context } from 'cordis'
import type { NetworkLogin } from '../../shared/protocol.ts'

export function projectAdapterLogins(ctx: Context) {
  function snapshot(): NetworkLogin[] {
    return ctx.get('satori')?.bots.filter(bot => !bot.hidden).map(bot => {
      let original: Bot | undefined
      while (original = Reflect.get(bot, symbols.original)) bot = original
      const { sn, platform, status, user } = bot
      return { adapter_id: bot.ctx[Spec.key]?.config.id, sn, platform: platform ?? '', status,
        user: user && { id: user.id, name: user.name } }
    }) ?? []
  }

  async function* watch(signal: AbortSignal) {
    const { stream } = await import('@satoriapp/rpc')
    let previous: NetworkLogin[] | undefined
    // Read after dispatch: a gateway can announce a bot during its construction.
    for await (const _ of stream<void>(signal, publish => {
      const changed = () => publish()
      const stop = ctx.on('internal/service', name => { if (name === 'satori') changed() }, { global: true })
      const listeners = (['login-added', 'login-updated', 'login-removed'] as const)
        .map(name => ctx.on(name, changed, { global: true }))
      publish()
      return () => { stop(); for (const dispose of listeners) dispose() }
    })) {
      const next = snapshot()
      if (isDeepStrictEqual(previous, next)) continue
      previous = next
      yield next
    }
    return previous ?? []
  }

  ctx.rpc.handle('adapter.logins', (params, signal) => params?.watch ? watch(signal) : snapshot(), 'local')
}

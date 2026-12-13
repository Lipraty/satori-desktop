import type {} from '@satoriapp/config'
import { isDeepStrictEqual } from 'node:util'
import { Spec } from '@cordisjs/spec'
import type {} from '@satoriapp/rpc'
import type { Bot } from '@satorijs/core'
import { symbols, type Context } from 'cordis'
import type { NetworkLogin } from '../shared/protocol.ts'

export function projectAdapterLogins(ctx: Context) {
  const rpc = ctx.rpc
  let satori = ctx.get('satori')
  function snapshot(): NetworkLogin[] {
    const configTree = ctx.get('configTree')
    return satori?.bots.map(tracked => {
      let bot = tracked
      let original: Bot | undefined
      while (original = Reflect.get(bot, symbols.original)) bot = original
      const config = bot.ctx[Spec.key]?.config
      const adapter_id = config?.id
      const adapter_label = config && (configTree?.label(config.name) ?? config.name)
      const { sn, platform, status, user } = bot
      return {
        ...(adapter_id && { adapter_id }), ...(adapter_label && { adapter_label }),
        sn, platform: platform ?? '', status, features: [...bot.features],
        ...(user && { user: { id: user.id, ...(user.name !== undefined && { name: user.name }),
          ...(user.avatar !== undefined && { avatar: user.avatar }) } }),
      }
    }) ?? []
  }

  const watchers = new Set<(logins: NetworkLogin[]) => void>()
  let previous: NetworkLogin[] | undefined
  let queued = false
  function changed() {
    if (queued || !watchers.size) return
    queued = true
    // Gateway bots can dispatch a login event before construction has assigned all fields.
    queueMicrotask(() => {
      queued = false
      if (!ctx.fiber.isRunning || !watchers.size) return
      const next = snapshot()
      if (isDeepStrictEqual(previous, next)) return
      previous = next
      for (const publish of watchers) publish(next)
    })
  }

  rpc.handle('adapter.logins', (params, signal) => params?.watch ? watchLogins(signal) : snapshot())

  async function* watchLogins(signal: AbortSignal) {
    // Only the optional RPC projection needs to load the RPC package.
    const { stream } = await import('@satoriapp/rpc')
    yield* stream<NetworkLogin[]>(signal, publish => {
      // A new observer must see current state even if a login event is queued.
      const latest = previous && !queued ? previous : snapshot()
      if (!watchers.size) previous = latest
      watchers.add(publish)
      publish(latest)
      return () => {
        watchers.delete(publish)
        if (!watchers.size) previous = undefined
      }
    })
    return previous ?? []
  }

  ctx.on('config/changed', changed)
  ctx.inject(['satori'], scope => {
    const current = scope.satori
    satori = current
    changed()
    scope.on('login-added', changed, { global: true })
    scope.on('login-updated', changed, { global: true })
    scope.on('login-removed', changed, { global: true })
    scope.effect(() => () => {
      if (satori !== current) return
      satori = undefined
      changed()
    })
  })
}

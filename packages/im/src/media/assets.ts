import { AsyncLocalStorage } from 'node:async_hooks'
import { fileURLToPath } from 'node:url'
import type {} from '@cordisjs/fs'
import type {} from '@cordisjs/http'
import { Spec } from '@cordisjs/spec'
import type { MediaResolver } from '@satoriapp/protocol'
import type { Bot } from '@satorijs/core'
import { symbols, type Context } from 'cordis'
import Schema from 'schemastery'
import { AttachmentStore } from './cache.ts'

const MiB = 1024 * 1024
const hour = 60 * 60 * 1000

export const MessageAssetsConfig = Schema.object({
  maxBytesMiB: Schema.number().min(16).max(16384).default(512).description('Maximum total cache size (MiB).'),
  maxEntryBytesMiB: Schema.number().min(1).max(512).default(32).description('Maximum cached file size (MiB).'),
  ttlHours: Schema.number().min(0).default(0).description('Hours before a cached file expires; 0 keeps it until evicted.'),
})
export type MessageAssetsConfig = Schemastery.TypeT<typeof MessageAssetsConfig>
export type OpenMedia = MediaResolver

export function createMessageAssets(ctx: Context, config: MessageAssetsConfig): OpenMedia {
  const { maxBytesMiB, maxEntryBytesMiB, ttlHours } = config
  const cache = new AttachmentStore({
    dir: fileURLToPath(ctx.std.fs.resolve('media')),
    maxBytes: maxBytesMiB * MiB,
    maxEntryBytes: maxEntryBytesMiB * MiB,
    ttlMs: ttlHours ? ttlHours * hour : undefined,
  })
  const lifetime = new AbortController()
  const requests = new AsyncLocalStorage<AbortSignal>()
  const namespaces = new WeakMap<Bot, string>()

  // An adapter can proxy a Satori route through std:http. In that case keep
  // the request cancellable and never follow redirects from a media URL.
  ctx.on('http/fetch', (_url, init, _config, next) => {
    const signal = requests.getStore()
    if (signal) {
      init.signal = init.signal ? AbortSignal.any([init.signal, signal]) : signal
      init.redirect = 'error'
    }
    return next()
  })
  ctx.effect(() => async () => {
    lifetime.abort()
    await cache.dispose()
  })

  return async ({ platform, selfId, key }, range, signal) => {
    const satori = ctx.satori
    let bot = satori.bots[`${platform}:${selfId}`]
    if (!bot) return
    for (;;) {
      const original: Bot | undefined = Reflect.get(bot, symbols.original)
      if (!original) break
      bot = original
    }
    let namespace = namespaces.get(bot)
    if (namespace === undefined) {
      // A disk hit must not cross plugin instances or authentication settings.
      // The full key is hashed; no credentials are written to disk.
      const owner = bot.ctx[Spec.key]?.config
      namespace = JSON.stringify([owner?.name ?? bot.adapterName, owner?.id, bot.ctx.fiber.config])
      namespaces.set(bot, namespace)
    }
    const headers = range ? { Range: range } : undefined
    return cache.resolve(namespace + key, async abort => {
      const request = new Request(key, { headers, signal: abort, redirect: 'error' })
      const response = await requests.run(request.signal, () => satori.handleInternalRoute(request))
      if (response.status < 300 || response.status >= 400 || response.status === 304) return response
      await response.body?.cancel()
      return new Response(null, { status: 502 })
    }, signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal, range)
  }
}

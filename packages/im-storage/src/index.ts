import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { parse, type Element } from '@cordisjs/element'
import type {} from '@cordisjs/fs'
import { parseInternalMedia, type InternalMediaTarget, type LoginIdentity } from '@satoriapp/protocol'
import { fetchInternal, resolveMedia } from '@satoriapp/protocol/media-node'
import { defineComponent } from 'cordis'
import Schema from 'schemastery'
import { AttachmentStore } from './cache.ts'

export { AttachmentStore }
export const Config = Schema.object({
  maxBytesMiB: Schema.number().min(16).max(16384).default(512),
  maxEntryBytesMiB: Schema.number().min(1).max(512).default(32),
  ttlHours: Schema.number().min(0).default(0),
})

export default defineComponent({
  name: 'sad:im-storage',
  inject: ['im', 'satori', 'std:fs'],
  Config,
  *apply(ctx, config: Schemastery.TypeT<typeof Config>) {
    const account = ctx.im.account.logins.find(login => login.platform === 'im')
    if (!account || !ctx.bots[`im:${account.user.id}`]) return
    // Keep independent IM accounts separate without depending on adapter settings or credentials.
    const namespace = createHash('sha256').update(account.user.id).digest('hex')
    const cache = new AttachmentStore({
      dir: fileURLToPath(ctx.std.fs.resolve(`media/${namespace}`)),
      maxBytes: config.maxBytesMiB * 1024 * 1024,
      maxEntryBytes: config.maxEntryBytesMiB * 1024 * 1024,
      ttlMs: config.ttlHours * 3600000,
    })
    const lifetime = new AbortController()
    const active = new Map<string, Promise<void>>()
    const queued = new Map<string, InternalMediaTarget>()
    yield async () => {
      queued.clear()
      lifetime.abort()
      await Promise.allSettled([cache.dispose(), ...active.values()])
    }

    function resolve({ key }: InternalMediaTarget, range?: string, signal?: AbortSignal) {
      return cache.resolve(key, abort => fetchInternal(ctx, key, range, abort), signal)
    }
    ctx.on('im/internal', resolve)

    // Background transfers never hold up a resource commit or follow external URLs.
    function drain() {
      if (!queued.size || active.size >= 4 || lifetime.signal.aborted) return
      const target = queued.values().next().value!
      queued.delete(target.key)
      const transfer = resolveMedia(ctx, target, undefined, lifetime.signal).then(async result => {
        if (result?.type === 'file') result.release()
        else await result?.stream?.cancel()
      }).catch(() => {
        // A missing or offline origin does not invalidate the resource.
      }).finally(() => {
        active.delete(target.key)
        drain()
      })
      active.set(target.key, transfer)
    }

    function enqueue(login: LoginIdentity, value: unknown) {
      if (typeof value !== 'string') return
      const target = parseInternalMedia(value)
      if (!target || target.platform !== login.platform || target.selfId !== login.selfId) return
      if (active.has(target.key) || queued.has(target.key)) return
      // Prefer recent observations. Skipped paths still resolve on demand.
      if (queued.size >= 256) queued.delete(queued.keys().next().value!)
      queued.set(target.key, target)
      drain()
    }

    function visit(login: LoginIdentity, elements: Element[]) {
      for (const { attrs, children } of elements) {
        enqueue(login, attrs.src)
        if (children.length) visit(login, children)
      }
    }

    ctx.on('im/resource', (type, resource, login) => {
      if (type === 'message' && resource.content?.includes('internal')) visit(login, parse(resource.content))
      else if ('avatar' in resource) enqueue(login, resource.avatar)
    })
    for (const login of ctx.im.account.logins) {
      enqueue({ platform: login.platform, selfId: login.user.id }, login.user.avatar)
    }
  },
})

import { createHash, timingSafeEqual } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type { Request, Response } from '@cordisjs/server'
import { isSapAction, sapError, SapError, type IM, type MediaResolver } from '@satoriapp/protocol'
import { resolveMedia, serveMedia } from '@satoriapp/protocol/media-node'
import { defineComponent } from 'cordis'
import Schema from 'schemastery'
import { drain, runAction } from './actions.ts'
import { serveEvents } from './events.ts'

export const Config = Schema.object({
  // Keep the root /v1 namespace available to the standard SP gateway.
  path: Schema.string().pattern(/^(?:\/(?!\.{1,2}(?:\/|$))[a-zA-Z0-9._~-]+)+$/).default('/sap'),
  token: Schema.string().pattern(/^[!-~]+$/).role('secret').required(),
})
export type Config = Schemastery.TypeT<typeof Config>

export default defineComponent({
  name: 'sad:sap-server',
  inject: ['im', 'std:server'],
  Config,
  apply(ctx, { path, token }: Config) {
    const im: IM = ctx.im
    const mediaResolver: MediaResolver = (...args) => resolveMedia(ctx, ...args)
    const server = ctx.intercept('std:server', { path }).std.server
    const lifetime = new AbortController()
    const active = new Set<ServerResponse>()
    const expected = createHash('sha256').update(token).digest()

    function checkToken(value: unknown) {
      return typeof value === 'string'
        && timingSafeEqual(expected, createHash('sha256').update(value).digest())
    }

    function authorized(request: Request) {
      const header = request.headers.get('authorization') ?? ''
      const match = /^Bearer ([!-~]+)$/i.exec(header)
      return !!match && checkToken(match[1])
    }

    async function guarded(request: Request, response: Response, handle: () => Promise<void>) {
      active.add(response._res)
      response.headers.set('cache-control', 'no-store')
      try {
        if (lifetime.signal.aborted) throw new SapError('unavailable')
        if (!authorized(request)) throw new SapError('unauthorized')
        await handle()
      } catch (error) {
        drain(request)
        if (response._res.destroyed) return
        if (response._res.headersSent) {
          response._res.destroy()
          return
        }
        const result = sapError(error)
        if (result.code === 'unauthorized') response.headers.set('www-authenticate', 'Bearer')
        if (result.code === 'too_large') response.headers.set('connection', 'close')
        response.status = result.status
        response.json({ code: result.code, message: result.message })
      } finally {
        active.delete(response._res)
      }
    }

    server.post(/^\/v1\/([^/]+)$/, async (request, response) => {
      await guarded(request, response, async () => {
        const action = request.params[1]
        if (!isSapAction(action)) throw new SapError('unknown_action')
        const result = await runAction(request, im, action)
        if (lifetime.signal.aborted) throw new SapError('unavailable')
        if (result === undefined) response.status = 204
        else response.json(result)
      })
    })

    const media = async (request: Request & { params: RegExpExecArray }, response: Response) => {
      await guarded(request, response, async () => {
        drain(request)
        const pathname = '/media/internal' + request.params[1]
        const search = request.url.slice(request.path.length)
        const handled = await serveMedia(mediaResolver, pathname, search, request._req, response._res, lifetime.signal)
        // serveMedia writes directly to the Node response; claim it for Cordis as well.
        response.status = handled ? response._res.statusCode : 404
      })
    }
    server.get(/^\/v1\/internal(\/.*)$/, media)
    server.head(/^\/v1\/internal(\/.*)$/, media)
    server.all(/^\/v1(?:\/.*)?$/, async (request, response) => {
      await guarded(request, response, async () => { throw new SapError('unknown_action') })
    })

    const closeEvents = serveEvents(ctx, server, im, checkToken, lifetime.signal)
    return () => {
      lifetime.abort()
      closeEvents()
      for (const response of active) response.destroy()
      active.clear()
    }
  },
})

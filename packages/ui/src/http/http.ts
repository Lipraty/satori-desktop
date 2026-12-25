import type { IncomingMessage, ServerResponse } from 'node:http'
import { isLocalAdmin, requestOrigin, sendJson as json } from '@satoriapp/rpc-http'
import type { Context } from 'cordis'
import { readMedia } from '../media.ts'
import { createStaticHandler, sendEntry } from './assets.ts'

interface HttpOptions {
  ctx: Context
  staticDir: string
  asset?: (pathname: string) => Promise<Response | undefined>
}

export async function createHttpHandler(options: HttpOptions) {
  const { staticDir, asset } = options
  const staticAssets = await createStaticHandler(staticDir)

  async function routeRequest(request: IncomingMessage, response: ServerResponse) {
    const url = request.url ?? '/'
    const isRead = request.method === 'GET' || request.method === 'HEAD'
    const pathname = new URL(url, 'http://localhost').pathname
    if (isRead && (url.startsWith('/entries/') || pathname === '/entries' || pathname.startsWith('/entries/'))) {
      const name = url.split('?', 1)[0]
      const file = name.startsWith('/entries/') && pathname === name ? await asset?.(name) : undefined
      if (!file) {
        json(response, 404, { ok: false, error: 'Not found.' })
        return
      }
      await sendEntry(file, request, response)
      return
    }
    const prefix = '/media/internal/'
    if (isRead && url.startsWith(prefix)) {
      if (!isLocalAdmin(request, requestOrigin(request))) {
        json(response, 403, { ok: false, error: 'Forbidden.' })
        return
      }
      const controller = new AbortController()
      response.once('close', () => controller.abort())
      const media = await readMedia(options.ctx, url.slice(prefix.length), request.headers.range, controller.signal)
      await sendEntry(media, request, response)
      return
    }
    if (isRead && await staticAssets?.(pathname, request, response)) return

    json(response, 404, { ok: false, error: 'Not found.' })
  }

  return {
    handle(request: IncomingMessage, response: ServerResponse) {
      return routeRequest(request, response).catch(() => {
        if (!response.headersSent && !response.destroyed)
          json(response, 500, { ok: false, error: 'Request failed.' })
        else response.destroy()
      })
    },
  }
}

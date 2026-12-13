import type { IncomingMessage, ServerResponse } from 'node:http'
import type { MediaResolver } from '@satoriapp/protocol'
import { sendJson as json } from '@satoriapp/rpc-http'
import { createStaticHandler, sendEntry } from './assets.ts'
import { serveMedia } from '@satoriapp/protocol/media-node'

interface HttpOptions {
  staticDir: string
  signal?: AbortSignal
  mediaResolver?: MediaResolver
  asset?: (pathname: string) => Promise<Response | undefined>
}

export async function createHttpHandler(options: HttpOptions) {
  const { staticDir, asset } = options
  const staticAssets = await createStaticHandler(staticDir)

  async function routeRequest(request: IncomingMessage, response: ServerResponse) {
    const url = request.url ?? '/'
    const isRead = request.method === 'GET' || request.method === 'HEAD'
    if (isRead && url.startsWith('/media/internal/')) {
      const query = url.indexOf('?')
      const pathname = query === -1 ? url : url.slice(0, query)
      const search = query === -1 ? '' : url.slice(query)
      if (!await serveMedia(options.mediaResolver, pathname, search, request, response, options.signal))
        json(response, 404, { ok: false, error: 'Not found.' })
      return
    }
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
    if (isRead && pathname.startsWith('/media/internal/')) {
      json(response, 404, { ok: false, error: 'Not found.' })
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

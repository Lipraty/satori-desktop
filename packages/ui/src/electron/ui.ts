import { resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ElectronProtocol } from '@satoriapp/electron'
import { UI_HOST, UI_SCHEME } from './schemes.ts'

type Renderer = string | ((url: URL, request: Request) => Promise<Response>)

export function createUiProtocolHandler(protocol: Pick<ElectronProtocol, 'fetch'>, renderer: Renderer, asset: (pathname: string) => Promise<Response | undefined>) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (url.protocol !== `${UI_SCHEME}:` || url.host !== UI_HOST || url.username || url.password)
      return new Response(null, { status: 404 })
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
    if (url.pathname.startsWith('/entries/')) {
      const response = await asset(url.pathname)
      if (!response) return new Response(null, { status: 404 })
      if (request.method === 'GET') return response
      await response.body?.cancel()
      return new Response(null, { status: response.status, headers: response.headers })
    }
    if (typeof renderer === 'function') return renderer(url, request)
    const root = resolve(renderer)
    const init = { method: request.method, signal: request.signal, redirect: 'error' } as const
    let pathname: string
    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      return new Response(null, { status: 404 })
    }
    if (/[\\\0]/.test(pathname)) return new Response(null, { status: 404 })
    const path = resolve(root, '.' + pathname)
    if (!path.startsWith(root + sep)) return new Response(null, { status: 404 })
    return protocol.fetch(pathToFileURL(path).href, init).catch(() => new Response(null, { status: 404 }))
  }
}

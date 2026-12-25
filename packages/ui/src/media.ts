import { HttpError } from '@cordisjs/http'
import type { Context } from 'cordis'

export async function readMedia(ctx: Context, key: string, range: string | null | undefined, signal: AbortSignal) {
  const http = ctx.get('std:http')
  if (!http || !/^[^/?#]+\/[^/?#]+\/(?!_api\/)[^?#]+/.test(key)) return new Response(null, { status: 404 })

  let source: Response
  try {
    source = await http(`satori:${key}`, { signal, headers: range ? { range } : {} })
  } catch (error) {
    if (!HttpError.is(error) || !error.response) return new Response(null, { status: 502 })
    source = error.response
  }
  // Never forward adapter cookies, redirects or error bodies to the renderer.
  const headers = new Headers({
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; sandbox",
    'x-content-type-options': 'nosniff',
  })
  const contentRange = source.headers.get('content-range')
  if (contentRange) headers.set('content-range', contentRange)
  if (!source.ok) {
    await source.body?.cancel()
    return new Response(null, { status: source.status, headers })
  }
  for (const name of ['content-type', 'content-length', 'accept-ranges']) {
    const value = source.headers.get(name)
    if (value && !(name === 'content-length' && source.headers.has('content-encoding'))) headers.set(name, value)
  }
  return new Response(source.body, { status: source.status, headers })
}

import { createReadStream } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { mediaFileHeaders, mediaHeaders, parseInternalMediaPath, type MediaResolver, type MediaResult } from '@satoriapp/protocol'

/** Serve an authorized internal resource. The caller chooses the HTTP namespace and access policy. */
export async function serveMedia(resolve: MediaResolver | undefined, pathname: string, search: string,
  request: IncomingMessage, response: ServerResponse, lifetime?: AbortSignal) {
  const target = parseInternalMediaPath(pathname, search)
  if (!target || !resolve) return false
  const controller = new AbortController()
  const disconnect = () => controller.abort()
  const signal = lifetime ? AbortSignal.any([controller.signal, lifetime]) : controller.signal
  response.once('close', disconnect)
  let media: MediaResult | undefined
  try {
    signal.throwIfAborted()
    media = await resolve(target, request.headers.range, signal)
    if (!media) return false
    if (signal.aborted) {
      if (media.type === 'stream') await media.stream?.cancel()
      response.destroy()
      return true
    }
    const head = request.method === 'HEAD'
    if (media.type === 'file') {
      const { status, headers, range } = mediaFileHeaders(media.contentType, media.size, request.headers.range)
      response.writeHead(status, headers)
      if (head || status === 416) response.end()
      else await pipeline(createReadStream(media.filePath, range), response, { signal })
    } else {
      const headers = mediaHeaders(media.contentType)
      if (media.contentRange) {
        headers['Content-Range'] = media.contentRange
        headers['Accept-Ranges'] = 'bytes'
      }
      response.writeHead(media.status, headers)
      if (!head && media.stream) await pipeline(media.stream, response, { signal })
      else {
        response.end()
        await media.stream?.cancel()
      }
    }
    return true
  } catch {
    if (response.headersSent || signal.aborted) response.destroy()
    else response.writeHead(502, { 'Cache-Control': 'no-store' }).end()
    return true
  } finally {
    if (media?.type === 'file') media.release()
    response.off('close', disconnect)
  }
}

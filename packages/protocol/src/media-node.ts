import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context } from 'cordis'
import type {} from '@cordisjs/http'
import type {} from '@satorijs/core'
import { createReadStream, type ReadStream } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { SapError } from './errors.ts'
import { mediaFileHeaders, mediaHeaders, parseInternalMediaPath, type InternalMediaTarget, type MediaResolver, type MediaResult } from './media.ts'

/** Read the original platform route, bypassing any installed internal: handler. */
export async function fetchInternal(ctx: Context, key: string, range?: string, signal?: AbortSignal) {
  const satori = ctx.get('satori')
  if (!satori) return new Response(null, { status: 404 })
  const request = new Request(key, { signal, headers: range ? { Range: range } : {}, redirect: 'error' })
  // Adapters may open a new HTTP request instead of forwarding the original Request.
  const active = new AsyncLocalStorage<boolean>()
  const off = ctx.on('http/fetch', (_url, init, _config, next) => {
    if (active.getStore()) {
      init.signal = init.signal ? AbortSignal.any([request.signal, init.signal]) : request.signal
      init.redirect = 'error'
    }
    return next()
  })
  try {
    const response = await active.run(true, () => satori.handleInternalRoute(request))
    if (response.status < 300 || response.status >= 400 || response.status === 304) return response
    await response.body?.cancel()
    return new Response(null, { status: 502 })
  } finally {
    off()
    active.disable()
  }
}

/** A handler owns the result, including a miss. Only an unhandled path falls through to Satori. */
export async function resolveMedia(ctx: Context, target: InternalMediaTarget, range?: string, signal?: AbortSignal): Promise<MediaResult | undefined> {
  signal?.throwIfAborted()
  const im = ctx.get('im')
  if (!im || !ctx.fiber.isRunning) throw new SapError('unavailable')
  const handled = ctx.bail(im, 'im/internal', target, range, signal)
  if (handled) return handled
  const response = await fetchInternal(ctx, target.key, range, signal)
  return {
    type: 'stream', stream: response.body, status: response.status,
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    contentRange: response.headers.get('content-range') ?? undefined,
  }
}

function toWeb(stream: Readable): ReadableStream<Uint8Array> {
  return Readable.toWeb(stream, { strategy: { highWaterMark: 0 } }) as ReadableStream<Uint8Array>
}

function closeUnusedFile(source: string | FileHandle, onClose?: () => void) {
  if (typeof source === 'string') onClose?.()
  else void source.close().then(onClose, onClose)
}

/** A supplied file handle is owned by the response, even when construction fails. */
export function createFileResponse(source: string | FileHandle, contentType: string, size: number, rangeHeader?: string | null, head = false, onClose?: () => void, signal?: AbortSignal): Response {
  let file: ReadStream | undefined
  let empty: Response
  try {
    const { status, headers, range } = mediaFileHeaders(contentType, size, rangeHeader)
    if (head || status === 416) {
      empty = new Response(null, { status, headers })
    } else {
      const options = signal ? { ...range, signal } : range
      file = typeof source === 'string' ? createReadStream(source, options) : source.createReadStream(options)
      // EOF, errors, and Web cancellation all close the descriptor before eviction can run.
      if (onClose) file.once('close', onClose)
      return new Response(toWeb(file), { status, headers })
    }
  } catch (error) {
    if (file) file.destroy()
    else closeUnusedFile(source, onClose)
    throw error
  }
  closeUnusedFile(source, onClose)
  return empty
}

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

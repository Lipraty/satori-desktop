import { constants } from 'node:fs'
import { open, realpath, type FileHandle } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { parseInternalMediaPath, type MediaFileResult } from '@satoriapp/protocol'
import { createFileResponse, resolveMedia } from '@satoriapp/protocol/media-node'
import type { Context } from 'cordis'
import { MEDIA_BASE } from './schemes.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges',
}

export function createMediaProtocolHandler(scope: Context, dataDir: string, lifetime?: AbortSignal) {
  return async (request: Request): Promise<Response> => {
    const { url } = request
    if (!url.startsWith(MEDIA_BASE)) return new Response(null, { status: 404, headers: cors })
    const query = url.indexOf('?')
    const target = parseInternalMediaPath('/media/internal/' + url.slice(MEDIA_BASE.length, query === -1 ? undefined : query),
      query === -1 ? '' : url.slice(query))
    if (!target) return new Response(null, { status: 404, headers: cors })
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        ...cors, 'Access-Control-Allow-Methods': 'GET, HEAD', 'Access-Control-Allow-Headers': 'Range',
      } })
    }
    const head = request.method === 'HEAD'
    if (request.method !== 'GET' && !head)
      return new Response(null, { status: 405, headers: { ...cors, Allow: 'GET, HEAD' } })
    const range = request.headers.get('range') ?? undefined
    const signal = lifetime ? AbortSignal.any([request.signal, lifetime]) : request.signal
    let lease: MediaFileResult | undefined
    let opened: FileHandle | undefined
    let unclaimed: ReadableStream<Uint8Array> | null | undefined
    try {
      signal.throwIfAborted()
      const result = await resolveMedia(scope, target, range, signal)
      if (!result) return new Response(null, { status: 404, headers: cors })
      if (result.type === 'file') {
        lease = result
        signal.throwIfAborted()
        const [path, root] = await Promise.all([realpath(result.filePath), realpath(dataDir)])
        if (!path.startsWith(join(root, 'media') + sep)) return new Response(null, { status: 404, headers: cors })
        signal.throwIfAborted()
        opened = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
        const info = await opened.stat()
        signal.throwIfAborted()
        if (!info.isFile() || info.size !== result.size) return new Response(null, { status: 404, headers: cors })
        const handle = opened
        opened = undefined
        lease = undefined
        const file = createFileResponse(handle, result.contentType, info.size, range, head, () => result.release(), signal)
        for (const [name, value] of Object.entries(cors)) file.headers.set(name, value)
        return file
      }
      unclaimed = result.stream
      signal.throwIfAborted()
      const headers = new Headers({
        ...cors,
        'Content-Type': result.contentType,
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
      })
      if (result.contentRange) {
        headers.set('Content-Range', result.contentRange)
        headers.set('Accept-Ranges', 'bytes')
      }
      // A provider may return a stream that doesn't itself observe the signal.
      if (!head && lifetime && unclaimed) unclaimed = unclaimed.pipeThrough(new TransformStream(), { signal })
      const response = new Response(head ? null : unclaimed, { status: result.status, headers })
      if (!head) unclaimed = undefined
      return response
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
      return new Response(null, { status: missing ? 404 : 502, headers: cors })
    } finally {
      if (opened) await opened.close().catch(() => {})
      lease?.release()
      void unclaimed?.cancel(signal.reason).catch(() => {})
    }
  }
}

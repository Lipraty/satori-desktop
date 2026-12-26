import { FsError, type DirRef } from '@cordisjs/fs'
import type {} from '@cordisjs/http'
import { Service, type Context } from 'cordis'
import { createHash, randomUUID } from 'node:crypto'

declare module 'cordis' {
  interface Context {
    storage: Storage
  }
}

export type MediaUsage = Record<'images' | 'videos' | 'audio' | 'files', { count: number, bytes: number }>

function rangeOf(range: string | null, size: number) {
  const match = range?.match(/^bytes=(\d*)-(\d*)$/i)
  if (!match || !match[1] && !match[2]) return
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size, Number(match[2]) + 1) : size
  return { start, end }
}

// Players often start with Range: bytes=0-. A complete 206 is also reusable.
function completeSize(response: Response) {
  const range = response.headers.get('content-range')
  if (response.status === 200 && !range) {
    const length = response.headers.get('content-length')
    return length && !response.headers.has('content-encoding') ? Number(length) : undefined
  }
  const match = response.status === 206 && range?.match(/^bytes 0-(\d+)\/(\d+)$/i)
  return match && Number(match[1]) + 1 === Number(match[2]) ? Number(match[2]) : null
}

export default class Storage extends Service {
  static inject = ['std:http', 'std:fs']
  private readonly cache: DirRef
  private readonly active = new Set<Promise<void>>()
  private clearing?: Promise<void>

  constructor(ctx: Context) {
    super(ctx, 'storage')
    this.cache = ctx.std.fs.dir('storage/media')
    ctx.on('http/fetch', async (url, init, _, next) => {
      if (url.protocol !== 'satori:' || init.method !== 'GET' || !/^[^/]+\/[^/]+\/(?!_(?:tmp|api)\/).+/.test(url.pathname)) return next()
      if (this.clearing) await this.clearing
      const key = createHash('sha256').update(url.href).digest('hex')
      const entry = this.cache.dir(key)
      const release = this.hold()
      try {
        const hit = await this.read(entry, init.headers instanceof Headers ? init.headers.get('range') : null)
        if (hit) {
          if (!hit.body) {
            release()
            return hit
          }
          const stream = new TransformStream<Uint8Array>()
          void hit.body.pipeTo(stream.writable, { signal: init.signal ?? undefined }).then(release, release)
          return new Response(stream.readable, hit)
        }
        const response = await next()
        const size = completeSize(response)
        if (!response.body || size === null) {
          release()
          return response
        }
        const disk = new TransformStream<Uint8Array>()
        const writer = disk.writable.getWriter()
        let aborted = false
        const saved = this.save(entry, response.headers, disk.readable, size).catch(async error => {
          if (aborted) return
          ctx.logger.warn('Could not cache media: %s', error instanceof FsError ? error.code : error)
          if (!disk.readable.locked) await disk.readable.cancel(error)
        }).finally(release)
        // A tee would queue the entire file for the slower reader. Let both sinks apply backpressure.
        const stream = new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, controller) {
            await writer.write(chunk).catch(() => saved)
            controller.enqueue(chunk)
          },
          async flush() {
            await writer.close().catch(() => saved)
            await saved
          },
        })
        void response.body.pipeTo(stream.writable, { signal: init.signal ?? undefined }).catch(error => {
          aborted = true
          return writer.abort(error)
        })
        return new Response(stream.readable, response)
      } catch (error) {
        release()
        throw error
      }
    }, { prepend: true })
  }

  private hold() {
    const lease = Promise.withResolvers<void>()
    this.active.add(lease.promise)
    return () => {
      this.active.delete(lease.promise)
      lease.resolve()
    }
  }

  private async metadata(entry: DirRef) {
    const file = entry.file('body')
    const { size } = await this.ctx.std.fs.stat(file.url)
    return { file, size, type: await entry.file('type').text() }
  }

  async usage(signal: AbortSignal): Promise<MediaUsage> {
    if (this.clearing) await this.clearing
    const release = this.hold()
    const usage: MediaUsage = {
      images: { count: 0, bytes: 0 }, videos: { count: 0, bytes: 0 },
      audio: { count: 0, bytes: 0 }, files: { count: 0, bytes: 0 },
    }
    try {
      if (!await this.ctx.std.fs.exists(this.cache.url)) return usage
      for await (const entry of this.cache.list()) {
        signal.throwIfAborted()
        // Only published entries have a URL digest. In-progress downloads use temporary UUIDs.
        if (entry.type !== 'directory' || !/^[a-f0-9]{64}$/.test(entry.name)) continue
        const { type, size } = await this.metadata(entry)
        const mime = type.toLowerCase()
        const group = mime.startsWith('image/') ? usage.images : mime.startsWith('video/') ? usage.videos
          : mime.startsWith('audio/') ? usage.audio : usage.files
        group.count++
        group.bytes += size
      }
      return usage
    } finally {
      release()
    }
  }

  private async read(entry: DirRef, range: string | null) {
    try {
      const { file, size, type } = await this.metadata(entry)
      const headers = new Headers({ 'accept-ranges': 'bytes', 'content-type': type })
      const slice = rangeOf(range, size)
      if (!slice) {
        headers.set('content-length', String(size))
        return new Response(file.stream(), { headers })
      }
      const { start, end } = slice
      if (start >= end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
      headers.set('content-range', `bytes ${start}-${end - 1}/${size}`)
      headers.set('content-length', String(end - start))
      return new Response(file.slice(start, end).stream(), { status: 206, headers })
    } catch (error) {
      if (!(error instanceof FsError)) throw error
      if (error.code !== 'NotFound') this.ctx.logger.warn('Could not read cached media: %s', error.code)
    }
  }

  private async save(entry: DirRef, headers: Headers, body: ReadableStream<Uint8Array>, size?: number) {
    const fs = this.ctx.std.fs
    const temp = this.cache.dir(randomUUID())
    await fs.mkdir(temp.url, { recursive: true })
    try {
      const file = temp.file('body')
      await file.write(body, { mode: 0o600 })
      if (size !== undefined && (await fs.stat(file.url)).size !== size) return
      await temp.file('type').write(headers.get('content-type') ?? 'application/octet-stream', { mode: 0o600 })
      // Concurrent misses can finish in either order. Only publish a complete pair.
      await fs.rename(temp.url, entry.url)
    } catch (error) {
      if (!(error instanceof FsError) || !['AlreadyExists', 'DirectoryNotEmpty'].includes(error.code)) throw error
    } finally {
      await fs.remove(temp.url, { recursive: true, force: true })
    }
  }

  clear() {
    return this.clearing ??= Promise.all(this.active).then(() =>
      this.ctx.std.fs.remove(this.cache.url, { recursive: true, force: true }),
    ).finally(() => { this.clearing = undefined })
  }
}

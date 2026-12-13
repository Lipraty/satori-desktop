import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { MediaFileResult, MediaResult } from '@satoriapp/protocol'

const MiB = 1024 * 1024

interface Options {
  dir: string
  maxBytes?: number
  maxEntryBytes?: number
  ttlMs?: number
}
interface Entry {
  filePath: string
  contentType: string
  size: number
  created: number
  pins: number
}

type Fetch = (signal: AbortSignal) => Promise<Response>

export class AttachmentStore {
  private readonly dir: string
  private readonly capacity: number
  private readonly limit: number
  private readonly ttl: number
  private readonly entries = new Map<string, Entry>()
  private readonly pending = new Map<string, Promise<MediaResult>>()
  private readonly removing = new Map<string, Promise<void>>()
  private readonly lifetime = new AbortController()
  private ready?: Promise<void>
  private size = 0

  constructor(options: Options) {
    this.dir = options.dir
    this.capacity = options.maxBytes ?? 512 * MiB
    this.limit = Math.min(this.capacity, options.maxEntryBytes ?? 32 * MiB)
    this.ttl = options.ttlMs || Infinity
  }

  private async restore() {
    await mkdir(this.dir, { recursive: true })
    const files = []
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const filePath = join(this.dir, entry.name)
      if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.part$/.test(entry.name)) {
        await rm(filePath, { force: true })
        continue
      }
      const match = /^([a-f0-9]{64})\.([\w-]+)\.bin$/.exec(entry.name)
      if (!match) continue
      const { size, birthtimeMs, mtimeMs } = await stat(filePath)
      const contentType = Buffer.from(match[2], 'base64url').toString()
      files.push({ key: match[1], mtimeMs, filePath, contentType, size, created: birthtimeMs, pins: 0 })
    }
    for (const file of files.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      this.entries.set(file.key, file)
      this.size += file.size
    }
    this.prune()
  }

  private prune() {
    if (this.lifetime.signal.aborted) return
    for (const [key, entry] of this.entries) {
      if (this.size <= this.capacity && this.ttl === Infinity) break
      if (entry.pins || (this.size <= this.capacity && Date.now() - entry.created < this.ttl)) continue
      this.entries.delete(key)
      this.size -= entry.size
      const removal = rm(entry.filePath, { force: true }).catch(() => {}).finally(() => this.removing.delete(key))
      this.removing.set(key, removal)
    }
  }

  private lease(key: string, entry: Entry): MediaFileResult {
    this.entries.delete(key)
    this.entries.set(key, entry)
    entry.pins++
    let held = true
    return {
      type: 'file',
      filePath: entry.filePath,
      contentType: entry.contentType,
      size: entry.size,
      release: () => {
        if (!held) return
        held = false
        entry.pins--
        this.prune()
      },
    }
  }

  async resolve(input: string, fetch: Fetch, signal?: AbortSignal): Promise<MediaResult> {
    const key = createHash('sha256').update(input).digest('hex')
    const abort = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    await (this.ready ??= this.restore())
    while (this.pending.has(key)) {
      abort.throwIfAborted()
      const wait = Promise.withResolvers<void>()
      const cancel = () => wait.reject(abort.reason)
      abort.addEventListener('abort', cancel, { once: true })
      this.pending.get(key)!.then(wait.resolve.bind(null, undefined), wait.resolve.bind(null, undefined))
      try {
        await wait.promise
      } finally {
        abort.removeEventListener('abort', cancel)
      }
    }
    abort.throwIfAborted()
    const entry = this.entries.get(key)
    if (entry && Date.now() - entry.created < this.ttl) {
      const now = new Date()
      void utimes(entry.filePath, now, now).catch(() => {})
      return this.lease(key, entry)
    }
    this.prune()
    const task = this.download(key, fetch, abort)
    this.pending.set(key, task)
    try {
      return await task
    } finally {
      this.pending.delete(key)
    }
  }

  private async download(key: string, fetch: Fetch, signal: AbortSignal): Promise<MediaResult> {
    const response = await fetch(signal)
    const { status, headers, body } = response
    const contentType = headers.get('content-type') || 'application/octet-stream'
    const contentRange = headers.get('content-range') ?? undefined
    const mime = Buffer.from(contentType).toString('base64url')
    if (
      status !== 200 ||
      !body ||
      this.entries.has(key) ||
      mime.length > 150 ||
      Number(headers.get('content-length')) > this.limit
    ) {
      return { type: 'stream', status, contentType, contentRange, stream: body }
    }

    const temporary = join(this.dir, `${randomUUID()}.part`)
    const file = await open(temporary, 'wx+')
    const reader = body.getReader()
    const cancel = () => void reader.cancel(signal.reason).catch(() => {})
    signal.addEventListener('abort', cancel, { once: true })
    let size = 0
    let handedOff = false
    try {
      for (;;) {
        signal.throwIfAborted()
        const { value, done } = await reader.read()
        signal.throwIfAborted()
        if (done) break
        if (size + value.length > this.limit) {
          // Unknown length: replay the bounded prefix, then pull the rest on demand.
          async function* stream() {
            try {
              if (size) yield* file.createReadStream({ start: 0, end: size - 1, autoClose: false })
              yield value!
              for (;;) {
                const chunk = await reader.read()
                if (chunk.done) return
                yield chunk.value
              }
            } finally {
              await file.close()
              await reader.cancel().catch(() => {})
            }
          }
          handedOff = true
          const output = Readable.from(stream(), { objectMode: false, signal })
          return {
            type: 'stream',
            status,
            contentType,
            stream: Readable.toWeb(output) as ReadableStream<Uint8Array>,
          }
        }
        await file.writeFile(value)
        size += value.length
      }
      await file.close()
      const filePath = join(this.dir, `${key}.${mime}.bin`)
      // A previous eviction may still be unlinking this exact path.
      const removal = this.removing.get(key)
      if (removal) await removal
      signal.throwIfAborted()
      await rename(temporary, filePath)
      this.size += size
      const result = this.lease(key, { size, contentType, filePath, pins: 0, created: Date.now() })
      this.prune()
      return result
    } finally {
      signal.removeEventListener('abort', cancel)
      if (!handedOff) await file.close()
      await rm(temporary, { force: true })
    }
  }

  async dispose() {
    this.lifetime.abort()
    await Promise.allSettled([this.ready, ...this.pending.values(), ...this.removing.values()])
  }
}

import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { MediaFileResult, MediaResult, MediaStreamResult } from '@satoriapp/protocol'

interface AttachmentStoreConfig {
  dir: string
  maxBytes?: number
  maxEntryBytes?: number
  ttlMs?: number
}

interface Metadata {
  contentType: string
  size: number
  createdAt: number
}

type ByteStream = ReadableStream<Uint8Array>

type FetchMedia = (signal?: AbortSignal) => Promise<Response>

function toWeb(stream: Readable): ByteStream {
  return Readable.toWeb(stream, { strategy: { highWaterMark: 0 } }) as ByteStream
}

// Keep the already-written prefix on disk when a chunk crosses the entry limit.
function prepend(prefix: ByteStream | undefined, chunk: Uint8Array, reader: ReadableStreamDefaultReader<Uint8Array>): ByteStream {
  let initial = prefix?.getReader()
  let overflow: Uint8Array | undefined = chunk
  return new ReadableStream({
    async pull(controller) {
      try {
        if (initial) {
          const result = await initial.read()
          if (!result.done) {
            controller.enqueue(result.value)
            return
          }
          initial = undefined
        }
        if (overflow) {
          controller.enqueue(overflow)
          overflow = undefined
          return
        }
        const result = await reader.read()
        if (result.done) controller.close()
        else controller.enqueue(result.value)
      } catch (error) {
        await reader.cancel(error).catch(() => {})
        throw error
      }
    },
    async cancel(reason) {
      await Promise.all([initial?.cancel(reason), reader.cancel(reason)])
    },
  }, { highWaterMark: 0 })
}

const entryName = /^([a-f\d]{64})\.(?:bin|json)$/
const tempName = /^[a-f\d]{64}-[a-f\d-]+(?:-meta)?\.tmp$/

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

interface Waiter {
  signal?: AbortSignal
  settle(error: unknown, result?: MediaResult): void
}

interface Flight {
  abort: AbortController
  waiters: Set<Waiter>
}

// An uncacheable response still shares the in-flight request. No branch may queue unbounded data.
function share(result: MediaStreamResult, stream: ByteStream, waiters: Set<Waiter>) {
  const reader = stream.getReader()
  interface Branch {
    controller: ReadableStreamDefaultController<Uint8Array>
    ready: boolean
    detach(): void
  }
  const branches = new Set<Branch>()
  let reading = false
  function remove(branch: Branch, reason: unknown) {
    branches.delete(branch)
    branch.detach()
    if (branches.size) pump()
    else void reader.cancel(reason).catch(() => {})
  }
  function pump() {
    if (reading || !branches.size) return
    for (const branch of branches) if (!branch.ready) return
    reading = true
    void reader.read().then(({ done, value }) => {
      reading = false
      for (const branch of branches) {
        branch.ready = false
        if (done) {
          branch.controller.close()
          branch.detach()
        } else {
          branch.controller.enqueue(value)
        }
      }
      if (done) branches.clear()
    }, (error: unknown) => {
      for (const branch of branches) {
        branch.controller.error(error)
        branch.detach()
      }
      branches.clear()
    })
  }
  for (const waiter of waiters) {
    const { signal } = waiter
    let branch: Branch
    const abort = () => {
      branch.controller.error(signal!.reason)
      remove(branch, signal!.reason)
    }
    const output = new ReadableStream<Uint8Array>({
      start(controller) {
        branch = { controller, ready: false, detach: () => signal?.removeEventListener('abort', abort) }
        branches.add(branch)
        signal?.addEventListener('abort', abort, { once: true })
      },
      pull() {
        branch.ready = true
        pump()
      },
      cancel(reason) { remove(branch, reason) },
    }, { highWaterMark: 0 })
    waiter.settle(undefined, { ...result, stream: output })
  }
}

export class AttachmentStore {
  readonly #dir: string
  readonly #maxBytes: number
  readonly #maxEntryBytes: number
  readonly #ttlMs?: number
  readonly #flights = new Map<string, Flight>()
  readonly #loading = new Set<Promise<MediaResult>>()
  // Insertion order is least to most recently used, rebuilt from mtimes at startup.
  readonly #entries = new Map<string, Metadata>()
  readonly #leases = new Map<string, number>()
  #totalBytes = 0
  #lastTouch = 0
  #ready?: Promise<void>
  #tail = Promise.resolve()
  #pruneScheduled = false

  constructor({ dir, maxBytes = 512 * 1024 * 1024, maxEntryBytes = 32 * 1024 * 1024, ttlMs }: AttachmentStoreConfig) {
    this.#dir = dir
    this.#maxBytes = maxBytes
    this.#maxEntryBytes = Math.min(maxBytes, maxEntryBytes)
    this.#ttlMs = ttlMs
  }

  resolve(key: string, fetcher: FetchMedia, signal?: AbortSignal, variant?: string): Promise<MediaResult> {
    if (signal?.aborted) return Promise.reject(signal.reason)
    const hash = createHash('sha256').update(key).digest('hex')
    // Partial upstream requests share the disk entry, but not the in-flight body.
    const id = variant ? hash + '\n' + variant : hash
    let flight = this.#flights.get(id)
    if (!flight) {
      flight = { abort: new AbortController(), waiters: new Set() }
      this.#flights.set(id, flight)
      const current = flight
      const forget = () => {
        this.#loading.delete(load)
        if (this.#flights.get(id) === current) this.#flights.delete(id)
      }
      const load = this.#load(hash, fetcher, current.abort.signal)
      this.#loading.add(load)
      void load.then((result) => {
        forget()
        const waiters = current.waiters
        const soleWaiter = waiters.size === 1 ? waiters.values().next().value : undefined
        if (result.type === 'file') {
          // The flight pins the path from lookup/commit until each waiter has its own lease.
          if (soleWaiter) soleWaiter.settle(undefined, result)
          else {
            for (const waiter of waiters) waiter.settle(undefined, this.#lease(hash, result.filePath, result))
            result.release()
          }
        } else if (result.stream && (!soleWaiter || soleWaiter.signal)) {
          if (waiters.size) share(result, result.stream, waiters)
          else void result.stream.cancel().catch(() => {})
        } else {
          for (const waiter of waiters) waiter.settle(undefined, result)
        }
        waiters.clear()
      }, (error: unknown) => {
        forget()
        for (const waiter of current.waiters) waiter.settle(error)
        current.waiters.clear()
      })
    }
    const current = flight
    const { promise, resolve, reject } = Promise.withResolvers<MediaResult>()
    const waiter: Waiter = { signal, settle(error, result) {
      signal?.removeEventListener('abort', abort)
      if (result) resolve(result)
      else reject(error)
    } }
    const abort = () => {
      current.waiters.delete(waiter)
      waiter.settle(signal!.reason)
      if (!current.waiters.size) {
        if (this.#flights.get(id) === current) this.#flights.delete(id)
        current.abort.abort(signal!.reason)
      }
    }
    current.waiters.add(waiter)
    signal?.addEventListener('abort', abort, { once: true })
    return promise
  }

  async dispose() {
    for (const { abort } of this.#flights.values()) abort.abort()
    await Promise.allSettled(this.#loading)
    await this.#tail
  }

  #serialize<T>(action: () => Promise<T>): Promise<T> {
    const pending = this.#tail.then(async () => {
      await (this.#ready ??= this.#initialize())
      return action()
    })
    this.#tail = pending.then(() => {}, () => {})
    return pending
  }

  async #initialize() {
    await mkdir(this.#dir, { recursive: true })
    const names = await readdir(this.#dir)
    const hashes = new Set<string>()
    for (const name of names) {
      const match = entryName.exec(name)
      if (match) hashes.add(match[1])
      else if (tempName.test(name)) await rm(join(this.#dir, name), { force: true })
    }
    const entries: { hash: string; metadata: Metadata; mtime: number }[] = []
    for (const hash of hashes) {
      const file = join(this.#dir, hash + '.bin')
      try {
        const info = await lstat(file)
        const metadata: Metadata | null = JSON.parse(await readFile(join(this.#dir, hash + '.json'), 'utf8'))
        if (info.isFile() && metadata && typeof metadata.contentType === 'string'
          && !/[\r\n\x00]/.test(metadata.contentType) && info.size <= this.#maxEntryBytes
          && metadata.size === info.size && Number.isFinite(metadata.createdAt)) {
          entries.push({ hash, metadata, mtime: info.mtimeMs })
          continue
        }
      } catch (error) {
        if (!(error instanceof SyntaxError) && !isMissing(error)) throw error
      }
      await this.#remove(hash)
    }
    entries.sort((a, b) => a.mtime - b.mtime)
    this.#lastTouch = Math.ceil((entries.at(-1)?.mtime ?? 0) * 1000)
    for (const { hash, metadata } of entries) {
      this.#entries.set(hash, metadata)
      this.#totalBytes += metadata.size
    }
    await this.#prune()
  }

  async #remove(hash: string) {
    await rm(join(this.#dir, hash + '.json'), { force: true })
    await rm(join(this.#dir, hash + '.bin'), { force: true })
    const entry = this.#entries.get(hash)
    if (entry) {
      this.#entries.delete(hash)
      this.#totalBytes -= entry.size
    }
  }

  async #touch(path: string) {
    // Distinguish accesses in the same millisecond when restoring LRU order after restart.
    this.#lastTouch = Math.max(Date.now() * 1000, this.#lastTouch + 1)
    const seconds = this.#lastTouch / 1_000_000
    await utimes(path, seconds, seconds)
  }

  #expired(entry: Metadata, now: number) {
    return this.#ttlMs !== undefined && now - entry.createdAt >= this.#ttlMs
  }

  #lease(hash: string, filePath: string, { contentType, size }: Pick<Metadata, 'contentType' | 'size'>): MediaFileResult {
    this.#leases.set(hash, (this.#leases.get(hash) ?? 0) + 1)
    let released = false
    return {
      type: 'file', filePath, contentType, size,
      release: () => {
        if (released) return
        released = true
        const count = this.#leases.get(hash)!
        if (count > 1) {
          this.#leases.set(hash, count - 1)
          return
        }
        this.#leases.delete(hash)
        if (this.#totalBytes > this.#maxBytes
          || (this.#ttlMs !== undefined && this.#expired(this.#entries.get(hash)!, Date.now()))) {
          this.#schedulePrune()
        }
      },
    }
  }

  #schedulePrune() {
    if (this.#pruneScheduled) return
    this.#pruneScheduled = true
    void this.#serialize(async () => {
      this.#pruneScheduled = false
      await this.#prune()
    }).catch(() => {}) // A later fill or release can retry deferred eviction.
  }

  async #prune() {
    if (this.#ttlMs !== undefined) {
      const now = Date.now()
      for (const [hash, entry] of this.#entries) {
        if (!this.#leases.has(hash) && this.#expired(entry, now)) await this.#remove(hash)
      }
    }
    for (const hash of this.#entries.keys()) {
      if (this.#totalBytes <= this.#maxBytes) break
      if (!this.#leases.has(hash)) await this.#remove(hash)
    }
  }

  async #load(hash: string, fetcher: FetchMedia, signal: AbortSignal): Promise<MediaResult> {
    const filePath = join(this.#dir, hash + '.bin')
    let cacheable = true
    const hit = await this.#serialize(async () => {
      const entry = this.#entries.get(hash)
      if (!entry) return
      const now = Date.now()
      if (!this.#expired(entry, now)) {
        try {
          await this.#touch(filePath)
          this.#entries.delete(hash)
          this.#entries.set(hash, entry)
          return this.#lease(hash, filePath, entry)
        } catch (error) {
          if (!isMissing(error)) throw error
        }
      }
      if (this.#leases.has(hash)) cacheable = false
      else await this.#remove(hash)
    })
    if (signal.aborted) {
      hit?.release()
      signal.throwIfAborted()
    }
    if (hit) return hit

    const response = await fetcher(signal)
    const stream = response.body
    const contentType = response.headers.get('content-type') ?? 'application/octet-stream'
    if (signal.aborted) {
      await stream?.cancel(signal.reason).catch(() => {})
      signal.throwIfAborted()
    }
    // Do not store errors, partial responses, or other status codes as full representations.
    const length = response.headers.get('content-length')
    if (!cacheable || response.status !== 200 || !stream || (length && /^\d+$/.test(length) && Number(length) > this.#maxEntryBytes)) {
      const result: MediaStreamResult = { type: 'stream', stream, contentType, status: response.status }
      const contentRange = response.headers.get('content-range')
      if (contentRange) result.contentRange = contentRange
      return result
    }

    const staging = join(this.#dir, `${hash}-${randomUUID()}`)
    const tmp = staging + '.tmp'
    const tmpMeta = staging + '-meta.tmp'
    const reader = stream.getReader()
    let file: FileHandle | undefined
    let size = 0
    let handedOff = false
    let committed = false
    const abort = () => { void reader.cancel(signal.reason).catch(() => {}) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      file = await open(tmp, 'wx+', 0o600)
      for (;;) {
        signal.throwIfAborted()
        const { value, done } = await reader.read()
        signal.throwIfAborted()
        if (done) break
        if (size + value.byteLength > this.#maxEntryBytes) {
          await rm(tmp, { force: true })
          const output = prepend(size ? toWeb(file.createReadStream({ start: 0, end: size - 1 })) : undefined, value, reader)
          if (size) file = undefined // The prefix stream owns the unlinked file descriptor.
          handedOff = true
          return { type: 'stream', stream: output, contentType, status: response.status }
        }
        await file.writeFile(value)
        size += value.byteLength
      }
      const result = await this.#serialize(async () => {
        signal.throwIfAborted()
        // A different Range flight may have committed this path while we fetched.
        if (this.#leases.has(hash)) return
        await file!.close()
        file = undefined
        const metadata: Metadata = { contentType, size, createdAt: Date.now() }
        await writeFile(tmpMeta, JSON.stringify(metadata), { flag: 'wx', mode: 0o600 })
        await this.#touch(tmp)
        await rename(tmp, filePath)
        try {
          await rename(tmpMeta, join(this.#dir, hash + '.json'))
          committed = true
        } catch (error) {
          await this.#remove(hash)
          throw error
        }
        this.#totalBytes += size - (this.#entries.get(hash)?.size ?? 0)
        this.#entries.delete(hash)
        this.#entries.set(hash, metadata)
        const lease = this.#lease(hash, filePath, metadata)
        try {
          await this.#prune()
          return lease
        } catch (error) {
          lease.release()
          throw error
        }
      })
      if (result) return result
      await rm(tmp, { force: true })
      const output = toWeb(file!.createReadStream({ start: 0 }))
      file = undefined
      handedOff = true
      return { type: 'stream', stream: output, contentType, status: response.status }
    } finally {
      signal.removeEventListener('abort', abort)
      if (!handedOff) void reader.cancel().catch(() => {})
      await file?.close()
      if (!handedOff && !committed) {
        await rm(tmp, { force: true })
        await rm(tmpMeta, { force: true })
      }
    }
  }
}

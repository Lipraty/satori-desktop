import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createMediaProtocolHandler } from '../src/media.ts'

const url = 'sad-media://local/internal/qq/42/file'

test('media protocol rejects files outside the cache, missing files and size changes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'satori-media-main-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cache = join(dir, 'media')
  const outside = join(dir, 'media-sibling')
  await mkdir(cache)
  await writeFile(outside, 'x')
  let filePath = outside
  const handler = createMediaProtocolHandler(async () => ({
    type: 'file', filePath, contentType: 'text/plain', size: 1, release() {},
  }), dir)
  const request = new Request(url)
  assert.equal((await handler(request)).status, 404)
  if (process.platform !== 'win32') {
    filePath = join(cache, 'link.bin')
    await symlink(outside, filePath)
    assert.equal((await handler(request)).status, 404)
  }
  filePath = join(cache, 'missing.bin')
  assert.equal((await handler(request)).status, 404)
  await writeFile(filePath, 'wrong size')
  assert.equal((await handler(request)).status, 404)
})

test('media protocol retains file leases through consumption and releases them on lifetime abort', { timeout: 2_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'satori-media-main-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cache = join(dir, 'media')
  const filePath = join(cache, 'cached.bin')
  await mkdir(cache)
  await writeFile(filePath, 'abcdef')

  let leases = 0
  let released
  const lifetime = new AbortController()
  const handler = createMediaProtocolHandler(async () => {
    leases++
    const done = Promise.withResolvers()
    released = done.promise
    return {
      type: 'file', filePath, contentType: 'text/plain', size: 6,
      release() { leases--; done.resolve() },
    }
  }, dir, lifetime.signal)
  const response = await handler(new Request(url))
  assert.equal(leases, 1)
  await response.text()
  await released

  await handler(new Request(url))
  assert.equal(leases, 1)
  lifetime.abort()
  await released
})

test('a lease obtained after cancellation is released without opening the file', { timeout: 2_000 }, async () => {
  const late = Promise.withResolvers()
  const abort = new AbortController()
  const handler = createMediaProtocolHandler(() => late.promise, '.', abort.signal)
  const response = handler(new Request(url))
  abort.abort()
  let released = 0
  late.resolve({
    type: 'file', filePath: './nonexistent-media-file', contentType: 'text/plain', size: 1,
    release() { released++ },
  })
  const result = await response
  assert.equal(result.status, 502)
  assert.equal(released, 1)
})

test('withdrawing IM stops a stream even when the provider ignores cancellation', { timeout: 2000 }, async () => {
  const lifetime = new AbortController()
  const stopped = Promise.withResolvers()
  const handler = createMediaProtocolHandler(async () => ({
    type: 'stream', status: 200, contentType: 'application/octet-stream',
    stream: new ReadableStream({ cancel: stopped.resolve }),
  }), '.', lifetime.signal)
  const reader = (await handler(new Request(url))).body.getReader()
  const reading = reader.read()
  lifetime.abort()
  await assert.rejects(reading, { name: 'AbortError' })
  assert.equal((await stopped.promise).name, 'AbortError')
})

test('direct media streams read on demand and propagate cancellation and HEAD', { timeout: 2_000 }, async () => {
  const cancelled = []
  let pulls = 0
  const handler = createMediaProtocolHandler(async ({ key }, range) => {
    if (key !== 'internal:qq/42/file?format=original' || range !== 'bytes=0-1') return
    return {
      type: 'stream', contentType: 'application/octet-stream', status: 206, contentRange: 'bytes 0-1/4',
      stream: new ReadableStream({
        pull(controller) {
          pulls++
          controller.enqueue(Uint8Array.of(42, 64))
        },
        cancel(reason) { cancelled.push(reason) },
      }, { highWaterMark: 0 }),
    }
  }, '.')
  const options = { headers: { Range: 'bytes=0-1' } }
  const response = await handler(new Request(url + '?format=original', options))
  assert.equal(response.headers.get('Content-Range'), 'bytes 0-1/4')
  assert.equal(pulls, 0)
  const reader = response.body.getReader()
  await reader.read()
  await reader.cancel('consumer disconnected')

  const head = await handler(new Request(url + '?format=original', { ...options, method: 'HEAD' }))
  assert.equal(head.body, null)
  assert.deepEqual(cancelled, ['consumer disconnected', undefined])
})

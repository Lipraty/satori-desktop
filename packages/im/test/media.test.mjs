import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AttachmentStore } from '@satoriapp/im'
import { createFileResponse } from '@satoriapp/protocol/media-node'
import { parseInternalMediaPath } from '@satoriapp/protocol'

async function cacheDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'satori-media-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const key = 'internal:qq/42/_tmp/avatar.png?size=2'
const noFetch = () => assert.fail('Unexpected upstream fetch')

test('concurrent readers share one disk cache fill that survives restart', async (t) => {
  const dir = await cacheDir(t)
  const cache = new AttachmentStore({ dir })
  const sent = Promise.withResolvers()
  const release = Promise.withResolvers()
  async function fetcher() {
    sent.resolve()
    await release.promise
    return new Response('avatar', { headers: { 'Content-Type': 'image/png' } })
  }
  const first = cache.resolve(key, fetcher)
  await sent.promise
  const second = cache.resolve(key, noFetch)
  release.resolve()
  const [a, b] = await Promise.all([first, second])
  a.release()
  b.release()
  const cached = await new AttachmentStore({ dir }).resolve(key, noFetch)
  assert.equal(await readFile(cached.filePath, 'utf8'), 'avatar')
  cached.release()
})

test('LRU respects access order after restart; TTL uses creation time', async (t) => {
  const dir = await cacheDir(t)
  const clock = t.mock.method(Date, 'now', () => 2000)
  const config = { dir, maxBytes: 6, ttlMs: 100 }
  const cache = new AttachmentStore(config)
  for (const key of ['a', 'b']) {
    const file = await cache.resolve(key, () => new Response(key.repeat(3)))
    file.release()
  }
  clock.mock.mockImplementation(() => 2050)
  const a = await cache.resolve('a', noFetch)
  a.release()
  let restarted = new AttachmentStore(config)
  const c = await restarted.resolve('c', () => new Response('ccc'))
  c.release()
  const hit = await restarted.resolve('a', noFetch)
  hit.release()
  const evicted = await restarted.resolve('b', () => new Response('new'))
  assert.equal(await readFile(evicted.filePath, 'utf8'), 'new')
  evicted.release()
  clock.mock.mockImplementation(() => 2100)
  restarted = new AttachmentStore(config)
  const expired = await restarted.resolve('a', () => new Response('TTL'))
  assert.equal(await readFile(expired.filePath, 'utf8'), 'TTL')
  expired.release()
})

test('LRU keeps a cached file until every reader releases its lease', async (t) => {
  const dir = await cacheDir(t)
  const cache = new AttachmentStore({ dir, maxBytes: 8 })
  const fill = await cache.resolve('a', () => new Response('aaa'))
  fill.release()
  const [first, second] = await Promise.all([cache.resolve('a', noFetch), cache.resolve('a', noFetch)])
  const [b, c] = await Promise.all([
    cache.resolve('b', () => new Response('bbbb')),
    cache.resolve('c', () => new Response('cccc')),
  ])
  first.release()
  first.release()
  assert.equal(await readFile(second.filePath, 'utf8'), 'aaa')

  second.release()
  // A hit waits behind the deferred prune on the cache's serialized index.
  const hit = await cache.resolve('b', noFetch)
  await assert.rejects(readFile(fill.filePath, 'utf8'), { code: 'ENOENT' })
  hit.release()
  b.release()
  c.release()
})

test('overlapping range fills cannot replace a file another reader has leased', async (t) => {
  const cache = new AttachmentStore({ dir: await cacheDir(t) })
  const requested = Promise.withResolvers()
  const respond = Promise.withResolvers()
  const range = cache.resolve('a', async () => {
    requested.resolve()
    await respond.promise
    return new Response('newer')
  }, undefined, 'bytes=0-4')
  await requested.promise
  const file = await cache.resolve('a', () => new Response('original'))
  respond.resolve()
  const concurrent = await range
  assert.equal(await new Response(concurrent.stream).text(), 'newer')
  assert.equal(await readFile(file.filePath, 'utf8'), 'original')
  file.release()
})

test('an expired entry can fetch new bytes without replacing a pinned file', async (t) => {
  const dir = await cacheDir(t)
  const clock = t.mock.method(Date, 'now', () => 2000)
  const cache = new AttachmentStore({ dir, ttlMs: 100 })
  const pinned = await cache.resolve('a', () => new Response('old'))
  clock.mock.mockImplementation(() => 2100)
  const fresh = await cache.resolve('a', () => new Response('new'))
  assert.equal(await new Response(fresh.stream).text(), 'new')
  assert.equal(await readFile(pinned.filePath, 'utf8'), 'old')
  pinned.release()
  await cache.dispose()
  await assert.rejects(readFile(pinned.filePath, 'utf8'), { code: 'ENOENT' })
})

test('an oversized response with unknown size stays readable including its staged prefix', async (t) => {
  const dir = await cacheDir(t)
  const cache = new AttachmentStore({ dir, maxEntryBytes: 5 })
  const encoder = new TextEncoder()
  const chunks = ['abc', 'def', 'ghi']
  const unknown = await cache.resolve('unknown', () => new Response(new ReadableStream({
    pull(controller) {
      if (chunks.length) controller.enqueue(encoder.encode(chunks.shift()))
      else controller.close()
    },
  })))
  assert.equal(await new Response(unknown.stream).text(), 'abcdefghi')
  assert.deepEqual(await readdir(dir), [])
})

test('single flight shares an uncacheable response and one caller can cancel without losing the others', async (t) => {
  const cache = new AttachmentStore({ dir: await cacheDir(t), maxEntryBytes: 1 })
  const abort = new AbortController()
  const pending = cache.resolve(key, () => new Response('large', { headers: { 'Content-Length': '5' } }), abort.signal)
  const other = cache.resolve(key, noFetch)
  const [first, second] = await Promise.all([pending, other])
  abort.abort()
  await assert.rejects(new Response(first.stream).text(), { name: 'AbortError' })
  assert.equal(await new Response(second.stream).text(), 'large')
})

test('upstream failures are returned with status but never committed', async (t) => {
  const dir = await cacheDir(t)
  const cache = new AttachmentStore({ dir })
  const failure = await cache.resolve(key, () => new Response('denied', { status: 403 }))
  assert.equal(failure.status, 403)
  assert.equal(await new Response(failure.stream).text(), 'denied')
  const retry = await cache.resolve(key, () => new Response('allowed'))
  assert.equal(await readFile(retry.filePath, 'utf8'), 'allowed')
  retry.release()
})

test('file responses support open-ended and suffix ranges and report unsatisfiable ranges', async (t) => {
  const cache = new AttachmentStore({ dir: await cacheDir(t) })
  const file = await cache.resolve(key, () => new Response('0123456789', { headers: { 'Content-Type': 'video/mp4' } }))
  const open = createFileResponse(file.filePath, file.contentType, file.size, 'bytes=8-')
  assert.deepEqual([open.headers.get('content-range'), await open.text()], ['bytes 8-9/10', '89'])
  assert.equal(open.headers.get('x-content-type-options'), 'nosniff')
  const suffix = createFileResponse(file.filePath, file.contentType, file.size, 'bytes=-2')
  assert.equal(await suffix.text(), '89')
  const unsatisfiable = createFileResponse(file.filePath, file.contentType, file.size, 'bytes=10-')
  assert.deepEqual([unsatisfiable.status, unsatisfiable.headers.get('content-range')], [416, 'bytes */10'])
  file.release()
})

test('a web file response releases its lease when the file fails to open', { timeout: 2000 }, async (t) => {
  const dir = await cacheDir(t)
  const closed = Promise.withResolvers()
  const missing = createFileResponse(join(dir, 'missing'), 'text/plain', 6, undefined, false, closed.resolve)
  await assert.rejects(missing.text(), { code: 'ENOENT' })
  await closed.promise
})

test('HTTP internal-media targets preserve encoding and reject paths before normalization', () => {
  assert.equal(parseInternalMediaPath('/media/internal/qq/42/my%20photo.png', '?token=a%2Fb')?.key,
    'internal:qq/42/my%20photo.png?token=a%2Fb')
  assert.equal(parseInternalMediaPath('/media/internal/qq/42/hi%252ffile'), undefined)
  assert.equal(parseInternalMediaPath('/media/internal/qq/%252e%2e/file'), undefined)
  assert.equal(parseInternalMediaPath('/media/internal/qq/42/file', '?token=%2500'), undefined)
})

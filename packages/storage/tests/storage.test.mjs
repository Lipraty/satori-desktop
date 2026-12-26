import Fs from '@cordisjs/fs'
import NodeFs from '@cordisjs/fs-node'
import Http from '@cordisjs/http'
import Storage from '@satoriapp/storage'
import Satori, { Bot, Context } from '@satorijs/core'
import { deepEqual, equal, rejects } from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'satori-storage-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return async () => {
    const ctx = new Context()
    t.after(() => ctx.fiber.dispose())
    await ctx.use(Fs, { baseUrl: pathToFileURL(root + '/') })
    for (const plugin of [NodeFs, Http, Satori]) await ctx.use(plugin)
    const storage = ctx.plugin(Storage)
    await storage
    const bot = new Bot(ctx, {}, 'mock')
    bot.user = { id: 'self' }
    bot.online()
    return { ctx, bot, storage, http: ctx.std.http }
  }
}

const url = 'satori:mock/self/files/image?size=large'

test('Storage retains a complete Satori GET across restarts and serves ranges without a source', async t => {
  const open = await setup(t)
  const { ctx, bot, http } = await open()
  let requests = 0
  bot.defineInternalRoute('/files/image', async () => {
    requests++
    return new Response('abcdef', { headers: { 'content-type': 'image/png', 'set-cookie': 'private' } })
  })
  equal(await (await http(url)).text(), 'abcdef')
  equal(requests, 1)
  await ctx.fiber.dispose()

  const second = await open()
  const read = range => second.http(url, { headers: { range } })
  const partial = await read('bytes=1-2')
  equal(partial.status, 206)
  equal(partial.headers.get('content-range'), 'bytes 1-2/6')
  equal(partial.headers.get('content-type'), 'image/png')
  equal(partial.headers.get('set-cookie'), null)
  equal(await partial.text(), 'bc')
  equal(await (await read('bytes=-2')).text(), 'ef')
  equal(await (await read('bytes=3-')).text(), 'def')
  equal((await read('bytes=6-')).status, 416)
  for (const target of [url.replace('self', 'other'), url.replace('mock', 'other'), url.replace('large', 'small')]) {
    await rejects(second.http(target), error => error.response?.status === 404)
  }
  const hit = await second.http(url)
  const { signal } = new AbortController()
  const usage = second.ctx.storage.usage(signal)
  const clearing = second.ctx.storage.clear()
  equal(await hit.text(), 'abcdef')
  deepEqual((await usage).images, { count: 1, bytes: 6 })
  await clearing
  deepEqual((await second.ctx.storage.usage(signal)).images, { count: 0, bytes: 0 })
  await rejects(second.http(url), error => error.response?.status === 404)
})

test('Storage never promotes partial, failed or cancelled reads, and detaches with its scope', async t => {
  const open = await setup(t)
  const { http, bot, storage } = await open()
  const calls = []
  const cancelled = Promise.withResolvers()
  bot.defineInternalRoute('/files/image', async req => {
    calls.push(req.headers.get('range'))
    if (calls.length === 1) return new Response('ab', { status: 206, headers: { 'content-range': 'bytes 0-1/6' } })
    if (calls.length === 2) return new Response(null, { status: 404 })
    if (calls.length === 3) return new Response(new ReadableStream({
      pull(controller) { controller.enqueue(Uint8Array.of(1)) },
      cancel() { cancelled.resolve() },
    }))
    return new Response(String(calls.length))
  })
  equal(await (await http(url, { headers: { range: 'bytes=0-1' } })).text(), 'ab')
  await rejects(http(url), error => error.response?.status === 404)
  const reader = (await http(url)).body.getReader()
  await reader.read()
  await reader.cancel()
  await cancelled.promise
  equal(await (await http(url)).text(), '4')
  equal(await (await http(url)).text(), '4')
  deepEqual(calls, ['bytes=0-1', null, null, null])
  await storage.dispose()
  equal(await (await http(url)).text(), '5')
})

test('Only a complete byte range can satisfy a later full read', async t => {
  const open = await setup(t)
  const { bot, http } = await open()
  const calls = []
  bot.defineInternalRoute('/files/image', async req => {
    calls.push(req.headers.get('range'))
    return new Response(calls.length === 1 ? 'abc' : 'abcdef', {
      status: 206, headers: { 'content-range': 'bytes 0-5/6' },
    })
  })
  const read = () => http(url, { headers: { range: 'bytes=0-' } })
  equal(await (await read()).text(), 'abc')
  equal(await (await read()).text(), 'abcdef')
  const cached = await http(url)
  equal(cached.status, 200)
  equal(await cached.text(), 'abcdef')
  deepEqual(calls, ['bytes=0-', 'bytes=0-'])
})

test('Temporary uploads are not made permanent and other methods bypass Storage', async t => {
  const open = await setup(t)
  const { bot, http } = await open()
  bot.defineInternalRoute('/files/image', async req => new Response(req.method))
  equal(await (await http(url)).text(), 'GET')
  equal(await (await http('POST', url)).text(), 'POST')
  const [upload] = await bot.createUpload(new Blob(['temporary']))
  const target = upload.replace(/^internal:/, 'satori:')
  equal(await (await http(target)).text(), 'temporary')
  await bot.dispose()
  await rejects(http(target), error => error.response?.status === 404)
})

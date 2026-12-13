import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createHttpTransport, normalizeRemoteUrl } from '@satoriapp/rpc-http'
import { Context } from 'cordis'

test('remote URLs normalize HTTP(S) base paths and reject unsafe destinations', () => {
  assert.equal(normalizeRemoteUrl('  https://Example.COM:443/service///  '), 'https://example.com/service')
  for (const url of ['/relative', 'javascript:alert(1)']) {
    assert.throws(() => normalizeRemoteUrl(url), /HTTP or HTTPS/)
  }
  assert.throws(() => normalizeRemoteUrl('https://admin:token@example.com'), /credentials/)
  assert.throws(() => normalizeRemoteUrl('https://example.com/path?token=secret'), /query or fragment/)
  assert.throws(() => normalizeRemoteUrl('http://example.com', 'fixture-token'), /HTTPS or loopback/)
  assert.equal(normalizeRemoteUrl('http://[::1]:3811/', 'fixture-token'), 'http://[::1]:3811')
})

function mockEvents(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'EventSource')
  let stream
  class EventStream extends EventTarget {
    constructor() { super(); stream = this }
    close() { this.closed = true }
  }
  Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: EventStream })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'EventSource', previous)
    else delete globalThis.EventSource
  })
  return () => stream
}

function reply(value) {
  return new Response(`${JSON.stringify({ seq: 0, type: 'value', value })}\n{"seq":1,"type":"return"}\n`, {
    headers: { 'Content-Type': 'application/x-ndjson' },
  })
}

test('HTTP calls wait for events and retain their input while connecting', { timeout: 2000 }, async t => {
  const events = mockEvents(t)
  let stored
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    stored = JSON.parse(body).payload
    return reply(stored)
  })
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const transport = createHttpTransport(ctx, 'https://example.com/service')
  const input = { nested: { value: 1 } }
  const result = transport.call('save', input)
  input.nested.value = 2
  await setImmediate()
  assert.equal(stored, undefined)
  events().dispatchEvent(new Event('open'))
  assert.deepEqual(await result, { nested: { value: 1 } })
  await assert.rejects(transport.call('bad', { when: new Date() }), /JSON-compatible/)
})

test('HTTP reports disconnect and reconnect once per outage and honors unsubscribe', async t => {
  const events = mockEvents(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const transport = createHttpTransport(ctx, 'https://example.com')
  events().dispatchEvent(new Event('open'))
  const seen = []
  const stopDisconnect = transport.onDisconnect(() => seen.push('disconnected'))
  const stopReconnect = transport.onReconnect(() => seen.push('reconnected'))
  events().dispatchEvent(new Event('error'))
  events().dispatchEvent(new Event('error'))
  const stopLate = transport.onDisconnect(() => seen.push('late observer'))
  events().dispatchEvent(new Event('open'))
  stopDisconnect()
  stopReconnect()
  stopLate()
  events().dispatchEvent(new Event('error'))
  events().dispatchEvent(new Event('open'))
  assert.deepEqual(seen, ['disconnected', 'late observer', 'reconnected'])
})

test('HTTP calls report response failures and decode split UTF-8 frames', { timeout: 2000 }, async t => {
  const events = mockEvents(t)
  const headers = { 'Content-Type': 'application/x-ndjson; charset=utf-8' }
  const bytes = new TextEncoder().encode('\n{"seq":0,"type":"value","value":"你好"}\n\n{"seq":1,"type":"return"}\n')
  const responses = {
    auth: Response.json({ ok: false, error: 'Account access is not authorized.' }, { status: 403 }),
    contentType: Response.json({ ok: true, data: 1 }),
    eof: new Response('{"seq":0,"type":"value","value":1}\n', { headers }),
    badJson: new Response('{"seq":0,"type":"value","value":"seen"}\nnot json\n', { headers }),
    truncated: new Response('{"seq":0,"type":"value"', { headers }),
    oversized: new Response(new Uint8Array(8 * 1024 * 1024 + 1).fill(65), { headers }),
    unicode: new Response(new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.slice(i, i + 2))
        controller.close()
      },
    }), { headers }),
    network: new TypeError('network failed'),
    receiver: new Response('{"seq":0,"type":"value","value":1}\n', { headers }),
  }
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const response = responses[JSON.parse(body).route]
    if (response instanceof Error) throw response
    return response
  })
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const transport = createHttpTransport(ctx, 'https://example.com')
  events().dispatchEvent(new Event('open'))
  await assert.rejects(transport.call('auth'), /not authorized/)
  await assert.rejects(transport.call('contentType'), /invalid RPC response/i)
  await assert.rejects(transport.call('eof'), /terminal frame/i)
  const seen = []
  const bad = transport.call('badJson')
  bad.observe(value => seen.push(value))
  await assert.rejects(bad, /invalid RPC frame/i)
  assert.deepEqual(seen, ['seen'])
  await assert.rejects(transport.call('truncated'), /incomplete RPC frame/i)
  await assert.rejects(transport.call('oversized'), /frame is too large/i)
  assert.equal(await transport.call('unicode'), '你好')
  await assert.rejects(transport.call('network'), /network failed/)
  const failed = Promise.withResolvers()
  transport.start('receiver', undefined, () => { throw new Error('receiver failed') }, failed.resolve)
  assert.match((await failed.promise).message, /receiver failed/)
})

test('SSE reconnect neither interrupts nor replays a pending mutation', { timeout: 2000 }, async t => {
  const events = mockEvents(t)
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  let balance = 0
  t.after(() => finish.resolve())
  t.mock.method(globalThis, 'fetch', async (_, { body, signal }) => {
    balance += JSON.parse(body).payload
    const value = balance
    return new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
        started.resolve()
        finish.promise.then(() => {
          if (signal.aborted) return
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ seq: 0, type: 'value', value })}\n{"seq":1,"type":"return"}\n`))
          controller.close()
        })
      },
    }), { headers: { 'Content-Type': 'application/x-ndjson' } })
  })
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const transport = createHttpTransport(ctx, 'https://example.com')
  events().dispatchEvent(new Event('open'))
  const mutation = transport.call('charge', 1)
  await started.promise
  events().dispatchEvent(new Event('error'))
  events().dispatchEvent(new Event('open'))
  await setImmediate()
  finish.resolve()
  assert.equal(await mutation, 1)
  assert.equal(balance, 1)
})

test('disposing the HTTP client rejects an outstanding call', { timeout: 2000 }, async t => {
  const events = mockEvents(t)
  const started = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async (_, { signal }) => new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
      started.resolve()
    },
  }), { headers: { 'Content-Type': 'application/x-ndjson' } }))
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const transport = createHttpTransport(ctx, 'https://example.com')
  events().dispatchEvent(new Event('open'))
  const failed = assert.rejects(transport.call('pending'), /transport closed/i)
  await started.promise
  await ctx.fiber.dispose()
  await failed
})

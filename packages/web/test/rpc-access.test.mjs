import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { RpcRouter } from '@satoriapp/rpc'
import { createHttpTransport, createRpcHttpHandler } from '@satoriapp/rpc-http'
import { Context } from 'cordis'
import { EventSource } from 'undici'
import { client } from '../../../fixtures/http.mjs'
import { serverPeer } from '../src/peer.ts'

const origin = 'https://renderer.example'

async function listen(t, routes, prefix = '') {
  const router = new RpcRouter()
  router.register(routes)
  const policy = serverPeer(new Context(), 'fixture-account-token')
  const { handle, emit, close } = createRpcHttpHandler({ corsOrigin: origin, peer: request => policy(request, router) })
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0]
    if (!path.startsWith(`${prefix}/`)) return res.writeHead(404).end()
    return handle(path.slice(prefix.length), req, res)
  }).listen(0, '127.0.0.1')
  t.after(() => {
    close()
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  })
  await once(server, 'listening')
  return { url: `http://127.0.0.1:${server.address().port}${prefix}`, emit, close }
}

async function readFrames(response) {
  return (await response.text()).trim().split('\n').map(line => JSON.parse(line))
}

test('RPC and SSE enforce origin and local access boundaries', { timeout: 3000 }, async t => {
  let status = 'ready'
  const { url } = await listen(t, {
    'test.status': value => { if (value) status = value; return status },
    'config.snapshot': () => ({ local: true }),
  })
  const request = (path, options) => fetch(url + path, { ...options, signal: t.signal })
  const preflight = await request('/rpc', {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type, authorization' },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  assert.ok(preflight.headers.get('access-control-allow-headers')?.toLowerCase().split(/,\s*/).includes('authorization'))

  const denied = await request('/rpc', {
    method: 'POST', headers: { Origin: 'https://other.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ route: 'test.status', payload: 'compromised' }),
  })
  assert.equal(denied.status, 403)
  assert.equal(denied.headers.get('access-control-allow-origin'), null)
  const allowed = await request('/rpc', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ route: 'test.status' }),
  })
  assert.equal(allowed.headers.get('access-control-allow-origin'), origin)
  assert.equal((await allowed.json()).data, 'ready')
  assert.equal((await request('/rpc/events', { headers: { Origin: 'null' } })).status, 403)

  const guest = client(url, t.signal, { Origin: origin })
  const local = client(url, t.signal)
  assert.equal((await guest.raw('config.snapshot'))[0], 403)
  assert.deepEqual(await local.call('config.snapshot'), { local: true })
  assert.equal((await client(url, t.signal, { 'X-Forwarded-For': '192.0.2.42' }).raw('config.snapshot'))[0], 403)

  const privateFrames = await request('/rpc', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify({ route: 'config.snapshot' }),
  })
  assert.equal(privateFrames.status, 403)
  assert.match((await privateFrames.json()).error, /local access/)
  const accountFrames = await request('/rpc', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', Accept: 'application/x-ndjson', Authorization: 'Bearer secret' },
    body: JSON.stringify({ route: 'network.snapshot' }),
  })
  assert.equal(accountFrames.status, 403)
  assert.doesNotMatch(JSON.stringify(await accountFrames.json()), /secret/)
})

test('the HTTP client supplies account credentials to the real provider under a base path', { timeout: 3000 }, async t => {
  const { url } = await listen(t, {}, '/instance')
  const original = Object.getOwnPropertyDescriptor(globalThis, 'EventSource')
  Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: EventSource })
  const context = new Context()
  t.after(async () => {
    await context.fiber.dispose()
    if (original) Object.defineProperty(globalThis, 'EventSource', original)
    else delete globalThis.EventSource
  })
  const invalid = createHttpTransport(context, url, 'incorrect-token')
  const valid = createHttpTransport(context, url, 'fixture-account-token')
  await Promise.all([invalid.ready, valid.ready])
  await assert.rejects(invalid.call('network.snapshot'), /not authorized/i)
  await assert.rejects(valid.call('network.snapshot'), /not available/i)
})

test('remote RPC and events hide private configuration and UI asset paths', { timeout: 3000 }, async t => {
  const ui = { revision: 1, entries: [{ id: 'a', name: 'chat', src: '/private.js', css: ['/private.css'] }] }
  const projected = { revision: 1, entries: [{ id: 'a', name: 'chat' }] }
  const { url, emit } = await listen(t, {
    'ui.entry.list': async function* () { yield ui; return ui },
  })
  const guest = client(url, t.signal, { Origin: origin })
  const local = client(url, t.signal)
  assert.deepEqual(await guest.call('ui.entry.list'), projected)
  assert.deepEqual(await local.call('ui.entry.list'), ui)
  const streamed = await fetch(`${url}/rpc`, {
    method: 'POST', signal: t.signal,
    headers: { Origin: origin, 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify({ route: 'ui.entry.list' }),
  })
  assert.deepEqual((await readFrames(streamed)).filter(frame => frame.type === 'value').map(frame => frame.value), [projected])

  const remoteEvents = await guest.events()
  const localEvents = await local.events()
  emit('config.changed', { local: true })
  assert.equal((await localEvents.next()).value.topic, 'config.changed')
  emit('ui-entries-updated', ui)
  assert.deepEqual((await remoteEvents.next()).value.payload, projected)
  assert.deepEqual((await localEvents.next()).value.payload, ui)
  await remoteEvents.return()
  await localEvents.return()
})

test('final-only JSON calls return a generator’s final value', { timeout: 3000 }, async t => {
  const { url } = await listen(t, {
    'test.stream': async function* () { yield 'first'; return 'last' },
  })
  assert.equal(await client(url, t.signal).call('test.stream'), 'last')
})

test('HTTP RPC rejects unsupported and oversized results in both response modes', { timeout: 3000 }, async t => {
  const oversized = 'x'.repeat(8 * 1024 * 1024)
  const { url } = await listen(t, {
    'test.binary-result': () => new Uint8Array([1, 2]).buffer,
    'test.oversized-result': () => oversized,
  })
  const framed = route => fetch(`${url}/rpc`, {
    method: 'POST', signal: t.signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify({ route }),
  }).then(readFrames)
  const local = client(url, t.signal)
  const unsupported = await framed('test.binary-result')
  assert.equal(unsupported.at(-1).type, 'error')
  assert.match(unsupported.at(-1).error, /JSON-compatible/)
  assert.equal((await local.raw('test.binary-result'))[0], 500)
  const tooLarge = await framed('test.oversized-result')
  assert.equal(tooLarge.at(-1).type, 'error')
  assert.match(tooLarge.at(-1).error, /frame is too large/)
  assert.match((await local.raw('test.oversized-result'))[1].error, /too large/)
})

test('HTTP RPC rejects malformed multipart metadata and oversized request bodies', { timeout: 3000 }, async t => {
  const { url } = await listen(t, { echo: value => value })
  const post = body => fetch(`${url}/rpc`, { method: 'POST', body, signal: t.signal })
  const missing = new FormData()
  missing.append('rpc', JSON.stringify({ route: 'echo', payload: {} }))
  missing.append('attachment', new File([Uint8Array.of(1)], 'blob'))
  assert.equal((await post(missing)).status, 400)

  const invalid = new FormData()
  invalid.append('rpc', JSON.stringify({ route: 'echo', payload: {} }))
  invalid.append('binaries', JSON.stringify([['payload', 'missing']]))
  invalid.append('0', new File([Uint8Array.of(1)], 'blob'))
  const invalidResponse = await post(invalid)
  assert.equal(invalidResponse.status, 400)
  assert.match((await invalidResponse.json()).error, /invalid RPC binary envelope/i)

  const large = new FormData()
  large.append('rpc', JSON.stringify({ route: 'echo', payload: { text: 'x'.repeat(64 * 1024), data: null } }))
  large.append('binaries', JSON.stringify([['payload', 'data']]))
  large.append('0', new File([Uint8Array.of(1)], 'blob'))
  const metadata = await post(large)
  assert.equal(metadata.status, 400)
  assert.match((await metadata.json()).error, /too large/)

  const chunked = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(40 * 1024))
      controller.enqueue(new Uint8Array(32 * 1024))
      controller.close()
    },
  })
  const response = await fetch(`${url}/rpc`, {
    method: 'POST', duplex: 'half', headers: { 'Content-Type': 'application/json' }, body: chunked, signal: t.signal,
  })
  assert.match((await response.json()).error, /too large/)
})

test('disposing the HTTP provider aborts its evaluation and delivers its terminal error', { timeout: 3000 }, async t => {
  const stopped = Promise.withResolvers()
  const waiting = Promise.withResolvers()
  const { url, close } = await listen(t, {
    'test.pending': async function* (_, signal) {
      try {
        yield 'ready'
        const wake = Promise.withResolvers()
        signal.addEventListener('abort', wake.resolve, { once: true })
        waiting.resolve()
        await wake.promise
      } finally {
        stopped.resolve(signal.aborted)
      }
    },
  })
  const response = await fetch(`${url}/rpc`, {
    method: 'POST', signal: t.signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify({ route: 'test.pending' }),
  })
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = decoder.decode((await reader.read()).value, { stream: true })
  await waiting.promise
  close()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }
  text += decoder.decode()
  const frames = text.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(frames.at(-1).type, 'error')
  assert.match(frames.at(-1).error, /transport closed/i)
  assert.equal(await stopped.promise, true)
})

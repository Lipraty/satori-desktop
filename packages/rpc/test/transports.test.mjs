import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MessageChannel } from 'node:worker_threads'
import Server from '@cordisjs/server'
import Rpc, { observable } from '@satoriapp/rpc'
import RpcHttp, { createHttpTransport } from '@satoriapp/rpc-http'
import RpcIpc, { createPortRpcClient } from '@satoriapp/rpc-ipc'
import { Context } from 'cordis'
import { EventSource } from 'undici'

async function endpoints(t) {
  const backend = new Context()
  const host = await backend.use(Rpc)
  const server = await backend.use(Server, { host: '127.0.0.1', port: 0 })
  const http = backend.use(RpcHttp)
  const ipc = await backend.use(RpcIpc)
  await http
  const renderer = new Context()
  const browser = new Context()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'EventSource')
  Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: EventSource })
  const port = createPortRpcClient()
  t.after(async () => {
    port.close()
    await renderer.fiber.dispose()
    await browser.fiber.dispose()
    await backend.fiber.dispose()
    if (original) Object.defineProperty(globalThis, 'EventSource', original)
    else delete globalThis.EventSource
  })
  const { port1, port2 } = new MessageChannel()
  ipc.attach(port1)
  port.attach(port2)
  const network = createHttpTransport(browser, server.publicUrl)
  await network.ready
  return { backend, host, http, ipc: await renderer.use(Rpc, port), web: await browser.use(Rpc, network) }
}

async function contract(t, backend, host, client) {
  await t.test('readers and the waiter share an execution with early values and a final mutation', async t => {
    const resume = Promise.withResolvers()
    let serial = 0
    const remove = host.handle('generate', async function* () {
      const state = observable({ ticket: ++serial, text: '', entries: [] })
      const entries = state.entries
      yield state
      await resume.promise
      state.text += 'a'
      entries.push({ id: 'entry' })
      yield state
      state.text += 'b'
      return state
    })
    t.after(() => { resume.resolve(); remove() })

    const call = client.call('generate')
    const first = call[Symbol.asyncIterator]()
    const second = call[Symbol.asyncIterator]()
    const final = Promise.resolve(call)
    const initial = (await first.next()).value
    const { ticket } = initial
    assert.deepEqual((await second.next()).value, initial)
    await first.return()
    resume.resolve()

    const expected = { ticket, text: 'ab', entries: [{ id: 'entry' }] }
    assert.deepEqual(await Array.fromAsync(second), [
      { ...expected, text: 'a' }, expected,
    ])
    assert.deepEqual(await final, expected)
    assert.deepEqual(initial, { ticket, text: '', entries: [] })
    assert.notEqual((await client.call('generate')).ticket, ticket)
  })

  await t.test('a waiter keeps work alive after the last reader leaves and equal returns are not repeated', async t => {
    const finish = Promise.withResolvers()
    const remove = host.handle('same', async function* () {
      yield { sent: true }
      await finish.promise
      return { sent: true }
    })
    t.after(() => { finish.resolve(); remove() })
    const call = client.call('same')
    const final = Promise.resolve(call)
    const reader = call[Symbol.asyncIterator]()
    assert.deepEqual((await reader.next()).value, { sent: true })
    await reader.return()
    finish.resolve()
    assert.deepEqual(await final, { sent: true })
    assert.deepEqual(await Array.fromAsync(client.call('same')), [{ sent: true }])
  })

  await t.test('a missing final value stays undefined after progress', async t => {
    const remove = host.handle('empty', function* () { yield 'ready' })
    const removeVoid = host.handle('void', () => undefined)
    t.after(() => { remove(); removeVoid() })
    const call = client.call('empty')
    const values = Array.fromAsync(call)
    assert.equal(await call, undefined)
    assert.deepEqual(await values, ['ready'])
    assert.equal(await client.call('void'), undefined)
  })

  await t.test('reports a failure after delivering earlier values', async t => {
    const remove = host.handle('reject', async function* () {
      yield 'pending'
      throw new Error('Declined')
    })
    t.after(remove)
    const seen = []
    const call = client.call('reject')
    call.observe(value => seen.push(value))
    await assert.rejects(call, /Declined/)
    assert.deepEqual(seen, ['pending'])
  })

  await t.test('cancelling the last reader releases its handler without interrupting another call', async t => {
    const waiting = Promise.withResolvers()
    const released = Promise.withResolvers()
    const otherStarted = Promise.withResolvers()
    const otherFinish = Promise.withResolvers()
    const removeWatch = host.handle('watch', async function* (_, signal) {
      try {
        yield 'ready'
        const wake = Promise.withResolvers()
        signal.addEventListener('abort', wake.resolve, { once: true })
        waiting.resolve()
        await wake.promise
      } finally { released.resolve(signal.aborted) }
    })
    const removeOther = host.handle('other', async () => {
      otherStarted.resolve()
      await otherFinish.promise
      return 'still active'
    })
    t.after(() => { otherFinish.resolve(); removeWatch(); removeOther() })
    const other = Promise.resolve(client.call('other'))
    const call = client.call('watch')
    const reader = call[Symbol.asyncIterator]()
    assert.equal((await reader.next()).value, 'ready')
    await Promise.all([waiting.promise, otherStarted.promise])
    await reader.return()
    assert.equal(await released.promise, true)
    assert.equal(call.status, 'cancelled')
    otherFinish.resolve()
    assert.equal(await other, 'still active')
  })

  await t.test('disposing a route provider fails a pending reader and releases the handler', async t => {
    const waiting = Promise.withResolvers()
    const released = Promise.withResolvers()
    const owner = backend.inject(['rpc'], ctx => {
      ctx.rpc.handle('owned', async function* (_, signal) {
        try {
          yield 'ready'
          const wake = Promise.withResolvers()
          signal.addEventListener('abort', wake.resolve, { once: true })
          waiting.resolve()
          await wake.promise
        } finally { released.resolve(signal.aborted) }
      })
    })
    await owner
    t.after(() => owner.dispose())
    const reader = client.call('owned')[Symbol.asyncIterator]()
    assert.equal((await reader.next()).value, 'ready')
    await waiting.promise
    const failed = assert.rejects(reader.next(), /route removed/)
    await owner.dispose()
    await failed
    assert.equal(await released.promise, true)
  })

  await t.test('events are routed by topic and stop after unsubscribe', async t => {
    const first = Promise.withResolvers()
    const second = Promise.withResolvers()
    const seen = []
    const broken = client.on('updates', () => { throw new Error('Subscriber failed') })
    const witness = client.on('updates', value => {
      if (value === 'first') first.resolve()
      if (value === 'second') second.resolve()
    })
    const stop = client.on('updates', value => seen.push(value))
    t.after(() => { broken(); witness(); stop() })
    host.emit('updates', 'first')
    await first.promise
    broken()
    stop()
    host.emit('irrelevant', 'ignored')
    host.emit('updates', 'second')
    await second.promise
    assert.deepEqual(seen, ['first'])
  })
}

test('HTTP and IPC implement the same mRPC contract', { timeout: 8000 }, async t => {
  const { backend, host, http, ipc, web } = await endpoints(t)
  await t.test('local, IPC and HTTP calls fix their input before the caller mutates it', async t => {
    const remove = host.handle('inspect', async ({ attachments, labels }) => {
      await Promise.resolve()
      return { bytes: [...new Uint8Array(attachments[0].data)], labels }
    })
    t.after(remove)
    for (const client of [host, ipc, web]) {
      const bytes = Uint8Array.of(0, 127, 128, 255)
      const input = { attachments: [{ data: bytes.buffer }], labels: ['original'] }
      const result = client.call('inspect', input)
      bytes[0] = 42
      input.labels[0] = 'changed'
      assert.deepEqual(await result, { bytes: [0, 127, 128, 255], labels: ['original'] })
    }
  })
  for (const [name, client] of [['IPC', ipc], ['HTTP', web]]) {
    await t.test(name, t => contract(t, backend, host, client))
  }
  await t.test('disposing HTTP leaves the IPC provider and its events available', async () => {
    host.handle('ping', value => value + 1)
    await http.dispose()
    const event = Promise.withResolvers()
    ipc.on('update', event.resolve)
    host.emit('update', 'still here')
    assert.equal(await event.promise, 'still here')
    assert.equal(await ipc.call('ping', 3), 4)
  })
})

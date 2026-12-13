import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { MessageChannel } from 'node:worker_threads'
import Rpc, { RpcRouter, stream } from '@satoriapp/rpc'
import RpcIpc, { createPortRpcClient, createPortRpcServer } from '@satoriapp/rpc-ipc'
import { Context } from 'cordis'

function makeServer(t, routes) {
  const router = new RpcRouter()
  router.register(routes)
  const server = createPortRpcServer(router)
  t.after(server.close)
  return server
}

function connectClient(t, server) {
  const { port1, port2 } = new MessageChannel()
  t.after(() => port2.close())
  const client = createPortRpcClient()
  server.attach(port1)
  client.attach(port2)
  return { client, port1, port2 }
}

test('correlates concurrent RPC results and propagates route errors', { timeout: 2_000 }, async (t) => {
  const release = Promise.withResolvers()
  const server = makeServer(t, {
    async first(value) {
      await release.promise
      return value + 1
    },
    double: value => value * 2,
    async fail() { throw new Error('The route failed.') },
  })
  const { client } = connectClient(t, server)

  const first = client.call('first', 10)
  assert.equal(await client.call('double', 3), 6)
  await assert.rejects(Promise.resolve(client.call('fail')), /The route failed\./)
  release.resolve()
  assert.equal(await first, 11)
})

test('queued calls retain their input and are delivered after attaching a port', { timeout: 2_000 }, async t => {
  const server = makeServer(t, { echo: value => value })
  const client = createPortRpcClient()
  const bytes = Uint8Array.of(0, 127, 128, 255)
  const input = { data: bytes.buffer, labels: ['original'] }
  const first = client.call('echo', input)
  const second = client.call('echo', { labels: ['second'] })
  bytes[0] = 42
  input.labels[0] = 'changed'

  const { port1, port2 } = new MessageChannel()
  t.after(() => port2.close())
  server.attach(port1)
  client.attach(port2)

  assert.deepEqual(await Promise.all([first, second]), [{
    data: Uint8Array.of(0, 127, 128, 255).buffer,
    labels: ['original'],
  }, { labels: ['second'] }])
})

test('cancels a queued mutation before attaching the port', { timeout: 2_000 }, async t => {
  let value = 'original'
  const server = makeServer(t, {
    update() { value = 'changed' },
    read() { return value },
  })
  const client = createPortRpcClient()
  const pending = client.call('update')
  pending.cancel()
  await assert.rejects(pending, { name: 'AbortError' })
  const { port1, port2 } = new MessageChannel()
  t.after(() => port2.close())
  server.attach(port1)
  client.attach(port2)

  assert.equal(await client.call('read'), 'original')
})

test('unsubscribing from an event leaves other port listeners active', { timeout: 2_000 }, async t => {
  const server = makeServer(t, { barrier() {} })
  const { client } = connectClient(t, server)
  const { client: other } = connectClient(t, server)
  const seen = [], remaining = []
  const unsubscribe = client.subscribe('updates', value => seen.push(value))
  other.subscribe('updates', value => remaining.push(value))

  server.emit('updates', 'first')
  await Promise.all([client.call('barrier'), other.call('barrier')])
  unsubscribe()
  server.emit('updates', 'second')
  await Promise.all([client.call('barrier'), other.call('barrier')])

  assert.deepEqual(seen, ['first'])
  assert.deepEqual(remaining, ['first', 'second'])
})

test('a port throwing during broadcast is closed without blocking healthy ports', { timeout: 2_000 }, async (t) => {
  const server = makeServer(t, { barrier() {} })
  const { port1 } = connectClient(t, server)
  const { client: healthy } = connectClient(t, server)
  port1.postMessage = () => {
    throw new Error('Port is closing')
  }
  const closed = once(port1, 'close')
  const events = []
  healthy.subscribe('updates', event => events.push(event))

  server.emit('updates', 'still connected')
  await Promise.all([closed, healthy.call('barrier')])
  assert.deepEqual(events, ['still connected'])
})

test('closing a port rejects its pending calls without interrupting other subscribers', { timeout: 2_000 }, async (t) => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const server = makeServer(t, {
    wait() {
      started.resolve()
      return finish.promise
    },
    barrier() {},
  })
  const { client, port1, port2 } = connectClient(t, server)
  const { client: other } = connectClient(t, server)
  const remainingEvents = []
  other.subscribe('updates', event => remainingEvents.push(event))

  const rejected = assert.rejects(Promise.resolve(client.call('wait')), /RPC message port closed/)
  await started.promise
  const closed = once(port1, 'close')
  port2.close()
  await Promise.all([closed, rejected])
  finish.resolve()
  server.emit('updates', 'still connected')
  await other.call('barrier')

  assert.deepEqual(remainingEvents, ['still connected'])
})

test('a queued payload that cannot be cloned does not block other calls', { timeout: 2_000 }, async (t) => {
  const server = makeServer(t, { echo: (value) => value })
  const client = createPortRpcClient()
  const rejected = assert.rejects(Promise.resolve(client.call('echo', () => {})), { name: 'DataCloneError' })
  const result = client.call('echo', { value: 42 })
  const { port1, port2 } = new MessageChannel()
  t.after(() => port2.close())
  server.attach(port1)
  client.attach(port2)

  await rejected
  assert.deepEqual(await result, { value: 42 })
})

test('stopping from a frame callback does not advance the producer', { timeout: 2_000 }, async t => {
  const released = Promise.withResolvers()
  let value = 'original'
  const server = makeServer(t, {
    *watch() {
      try {
        yield 'watching'
        value = 'changed'
      } finally {
        released.resolve()
      }
    },
    read: () => value,
  })
  const { client } = connectClient(t, server)
  const first = Promise.withResolvers()
  let stop
  stop = client.start('watch', undefined, frame => {
    if (frame.type !== 'value') return
    stop()
    first.resolve(frame.value)
  }, first.reject)
  assert.equal(await first.promise, 'watching')
  await released.promise
  assert.equal(await client.call('read'), 'original')
})

test('an unresponsive event consumer is detached independently of the healthy port', { timeout: 2000 }, async t => {
  const server = makeServer(t, { ping: () => 'pong' })
  const { client } = connectClient(t, server)
  const { port1, port2 } = new MessageChannel()
  t.after(() => port2.close())
  server.attach(port1)
  port2.start()
  const closed = once(port2, 'close')
  for (let i = 0; i < 512; i++) {
    server.emit('change', i)
    if (i % 64 === 0) await client.call('ping')
  }
  await closed
  assert.equal(await client.call('ping'), 'pong')
})

test('a slow port grants one frame at a time instead of buffering a stream', { timeout: 2_000 }, async t => {
  let produced = 0
  const released = Promise.withResolvers()
  const server = makeServer(t, {
    *sequence() {
      try {
        for (let value = 1; value <= 3; value++) {
          produced = value
          yield value
        }
      } finally {
        released.resolve()
      }
    },
  })
  const { port1, port2 } = new MessageChannel()
  t.after(() => port2.close())
  server.attach(port1)

  let received = once(port2, 'message')
  port2.postMessage({ type: 'start', id: 7, route: 'sequence' })
  let [message] = await received
  assert.equal(message.frame.value, 1)
  assert.equal(produced, 1)

  received = once(port2, 'message')
  port2.postMessage({ type: 'pull', id: 7 })
  ;[message] = await received
  assert.equal(message.frame.value, 2)
  assert.equal(produced, 2)

  port2.postMessage({ type: 'cancel', id: 7 })
  await released.promise
})

test('a malformed frame cancels only its own call', { timeout: 2_000 }, async t => {
  const released = Promise.withResolvers()
  const server = makeServer(t, {
    *bad() {
      try {
        yield 'bad'
      } finally {
        released.resolve()
      }
    },
    double: value => value * 2,
  })
  const { client, port1 } = connectClient(t, server)
  const send = port1.postMessage.bind(port1)
  port1.postMessage = message => {
    if (message.type === 'frame' && message.frame.type === 'value' && message.frame.value === 'bad')
      send({ ...message, frame: { type: 'invalid', seq: 0 } })
    else
      send(message)
  }

  await assert.rejects(Promise.resolve(client.call('bad')), /Invalid RPC frame/)
  await released.promise
  assert.equal(await client.call('double', 7), 14)
})

test('an uncloneable response fails only its own call', { timeout: 2_000 }, async t => {
  const server = makeServer(t, {
    uncloneable: () => () => {},
    double: value => value * 2,
  })
  const { client } = connectClient(t, server)

  await assert.rejects(Promise.resolve(client.call('uncloneable')), /clone/i)
  assert.equal(await client.call('double', 9), 18)
})

test('disposing an attachment owner disconnects only its client', { timeout: 2_000 }, async t => {
  const backend = new Context()
  t.after(() => backend.fiber.dispose())
  const rpc = await backend.use(Rpc)
  const ipc = await backend.use(RpcIpc)
  rpc.handle('ping', () => 'pong')
  const channel = new MessageChannel()
  const other = new MessageChannel()
  const first = createPortRpcClient()
  const second = createPortRpcClient()
  t.after(() => { first.close(); second.close() })
  first.attach(channel.port2)
  second.attach(other.port2)
  const owner = backend.inject(['rpcIpc'], ctx => { ctx.rpcIpc.attach(channel.port1) })
  await owner
  ipc.attach(other.port1)
  assert.equal(await first.call('ping'), 'pong')
  const closed = Promise.withResolvers()
  first.onDisconnect(closed.resolve)
  await owner.dispose()
  await closed.promise
  await assert.rejects(first.call('ping'), /closed/)
  assert.equal(await second.call('ping'), 'pong')
})

test('closing a client releases an idle stream without closing another port', { timeout: 2_000 }, async t => {
  const released = Promise.withResolvers()
  const server = makeServer(t, {
    watch(_payload, signal) {
      return stream(signal, publish => {
        publish('current')
        return () => released.resolve(signal.aborted)
      })
    },
    double: value => value * 2,
  })
  const { client } = connectClient(t, server)
  const { client: other } = connectClient(t, server)
  const current = Promise.withResolvers()
  const watch = client.call('watch')
  watch.observe(current.resolve, current.reject)
  const rejected = assert.rejects(watch, /RPC message port closed/)

  assert.equal(await current.promise, 'current')
  client.close()
  await rejected
  assert.equal(await released.promise, true)
  assert.equal(await other.call('double', 10), 20)
})

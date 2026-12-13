import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Context } from 'cordis'
import Rpc, { evaluate, observable, startCall, stream } from '@satoriapp/rpc'

async function setup(t) {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const rpc = await root.use(Rpc)
  return { rpc }
}

test('retained references produce only the next append, including the last write before return', async t => {
  const { rpc } = await setup(t)
  rpc.handle('stream', function* () {
    const output = observable({ message: { content: '' } })
    const { message } = output
    message.content += 'one'
    yield output
    message.content += ' two'
    yield output
    message.content += ' three'
    return output
  })
  const frames = await Array.fromAsync(evaluate(rpc, 'stream', undefined, new AbortController()))
  assert.equal(frames[0].value.message.content, 'one')
  assert.deepEqual(frames.filter(frame => frame.type === 'delta').map(({ delta }) => [delta.o, delta.v]), [
    ['APPEND', ' two'], ['APPEND', ' three'],
  ])
})

test('a late reader receives the latest immutable baseline and does not consume another reader’s updates', async t => {
  const { rpc } = await setup(t)
  const resume = Promise.withResolvers()
  rpc.handle('feed', async function* () {
    const result = observable({ rows: [{ content: 'A' }] })
    const row = result.rows[0]
    yield result
    row.content += 'B'
    yield result
    await resume.promise
    row.content += 'C'
    return result
  })
  const stream = rpc.call('feed')
  const reader = stream[Symbol.asyncIterator]()
  const first = await reader.next()
  const second = await reader.next()
  second.value.rows[0].content = 'private change'
  const late = Array.fromAsync(stream)
  await reader.return()
  resume.resolve()
  assert.equal(first.value.rows[0].content, 'A')
  assert.deepEqual((await late).map(row => row.rows[0].content), ['AB', 'ABC'])
})

test('duplicate append frames are ignored; a gap never appends against the wrong baseline', async () => {
  let send
  const seen = []
  const result = startCall({ start(_route, _input, receive) { send = receive; return () => {} } }, 'output')
  result.observe(row => seen.push(row.text))
  send({ seq: 0, type: 'value', value: { text: 'A' } })
  const append = { seq: 1, type: 'delta', delta: { p: ['text'], o: 'APPEND', v: 'B' } }
  send(append)
  send(append)
  send({ ...append, seq: 3 })
  await assert.rejects(result, /gap/)
  assert.deepEqual(seen, ['A', 'AB'])
})

test('reentrant observation never repeats the current result or a terminal notification', () => {
  let send
  const call = startCall({ start(_route, _input, receive) { send = receive; return () => {} } }, 'progress')
  const values = []
  call.observe(() => call.observe(value => values.push(value)))
  send({ seq: 0, type: 'value', value: 'first' })
  call.observe(() => call.cancel(), error => values.push(error.name))
  assert.deepEqual(values, ['first', 'AbortError'])
})

test('a stalled reader is detached without stalling or truncating a healthy reader', async t => {
  const { rpc } = await setup(t)
  rpc.handle('many', function* () {
    for (let i = 0; i < 500; i++) yield i
    return 500
  })
  const call = rpc.call('many')
  const stalled = call[Symbol.asyncIterator]()
  const done = await call
  await setImmediate()
  assert.equal(done, 500)
  await assert.rejects(stalled.next(), /fell behind/)
})

test('a latest-value stream coalesces changes into the next delta and stops on route removal', { timeout: 2000 }, async t => {
  const { rpc } = await setup(t)
  const output = observable({ text: 'A' })
  let changed
  const remove = rpc.handle('watch', (_, signal) => stream(signal, publish => {
    changed = () => publish(output)
    changed()
    return () => { changed = undefined }
  }))

  const call = rpc.call('watch')
  const reader = call[Symbol.asyncIterator]()
  const initial = (await reader.next()).value
  assert.deepEqual(initial, { text: 'A' })
  output.text += 'B'
  changed()
  output.text += 'C'
  changed()
  assert.deepEqual((await reader.next()).value, { text: 'ABC' })
  assert.deepEqual(initial, { text: 'A' })

  const stopped = assert.rejects(reader.next(), /route removed/)
  remove()
  await stopped
  assert.equal(changed, undefined)
})

test('undefined is a state and cancellation releases a producer paused at a yield', { timeout: 2000 }, async () => {
  const controller = new AbortController()
  const listeners = new Set()
  const watch = stream(controller.signal, publish => {
    listeners.add(publish)
    publish(undefined)
    return () => listeners.delete(publish)
  })
  assert.deepEqual(await watch.next(), { done: false, value: undefined })
  for (const publish of listeners) publish('pending')
  controller.abort()
  assert.equal(listeners.size, 0)
  assert.deepEqual(await watch.next(), { done: true, value: undefined })
})

test('a cancelled evaluation does not wait for a producer that ignores its abort', { timeout: 2000 }, async t => {
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const released = Promise.withResolvers()
  t.after(resume.resolve)
  const invoker = {
    async *invoke() {
      try {
        started.resolve()
        await resume.promise
        yield 'late'
      } finally {
        released.resolve()
      }
    },
  }
  const controller = new AbortController()
  const frames = evaluate(invoker, 'watch', undefined, controller)
  const pending = frames.next()
  await started.promise
  controller.abort(new Error('Cancelled'))
  assert.deepEqual((await pending).value, { type: 'error', seq: 0, error: 'Cancelled' })
  assert.equal((await frames.next()).done, true)
  resume.resolve()
  await released.promise
})

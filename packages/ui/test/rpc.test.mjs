import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { Rpc } from '@satoriapp/rpc'
import { Context } from 'cordis'
import { createSSRApp, effectScope, isReadonly, ref } from 'vue'
import { rpcConnectionKey, useRpc } from '../ui/composables/rpc.ts'

test('the latest reactive input wins over a late RPC result', async t => {
  const root = new Context()
  const scope = effectScope()
  t.after(async () => { scope.stop(); await root.fiber.dispose() })
  await root.use(Rpc)
  const old = Promise.withResolvers()
  const latest = Promise.withResolvers()
  root.rpc.handle('search', query => {
    if (query === 'error') throw new Error('search failed')
    return query === 'old' ? old.promise : latest.promise
  })
  const query = ref('old')
  const state = scope.run(() => useRpc(() => root.rpc.call('search', query.value)))
  query.value = 'new'
  latest.resolve({ text: 'new' })
  await setImmediate()
  assert.equal(state.value.value.text, 'new')
  assert.equal(state.status.value, 'completed')
  assert.ok(isReadonly(state.value))
  old.resolve({ text: 'old' })
  await setImmediate()
  assert.equal(state.value.value.text, 'new')
  query.value = 'error'
  await setImmediate()
  assert.equal(state.status.value, 'failed')
  assert.match(state.error.value.message, /search failed/)
})

test('Vue scopes independently observe and release one RPC execution', async t => {
  const root = new Context()
  const firstScope = effectScope()
  const secondScope = effectScope()
  t.after(async () => { firstScope.stop(); secondScope.stop(); await root.fiber.dispose() })
  await root.use(Rpc)
  const outcome = Promise.withResolvers()
  root.rpc.handle('shared', () => outcome.promise)
  const call = root.rpc.call('shared')
  const first = firstScope.run(() => useRpc(() => call))
  const second = secondScope.run(() => useRpc(() => call))
  firstScope.stop()
  outcome.resolve('finished')
  await setImmediate()
  assert.equal(first.value.value, undefined)
  assert.equal(second.value.value, 'finished')

  const started = Promise.withResolvers()
  let aborted = false
  root.rpc.handle('watch', (_input, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => { aborted = true; resolve() }, { once: true })
    started.resolve()
  }))
  const lastScope = effectScope()
  t.after(() => lastScope.stop())
  lastScope.run(() => useRpc(() => root.rpc.call('watch')))
  await started.promise
  lastScope.stop()
  await setImmediate()
  assert.equal(aborted, true)
})

test('reconnect starts a fresh read without replaying explicit actions', async t => {
  const root = new Context()
  const scope = effectScope()
  t.after(async () => { scope.stop(); await root.fiber.dispose() })
  await root.use(Rpc)
  const connected = ref(true)
  const app = createSSRApp({}).provide(rpcConnectionKey, connected)
  const pending = Promise.withResolvers()
  let source = pending.promise
  let actions = 0
  root.rpc.handle('read', () => source)
  root.rpc.handle('action', () => ++actions)
  const state = app.runWithContext(() => scope.run(() => useRpc(() => root.rpc.call('read'))))
  await root.rpc.call('action')
  connected.value = false
  assert.equal(state.status.value, 'cancelled')
  source = Promise.resolve('after reconnect')
  connected.value = true
  pending.resolve('outdated')
  await setImmediate()
  assert.equal(state.value.value, 'after reconnect')
  assert.equal(actions, 1)
})

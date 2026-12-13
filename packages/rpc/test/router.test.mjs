import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localStart, Rpc, RpcRouter } from '@satoriapp/rpc'
import { Context } from 'cordis'

test('a conflicting route table leaves earlier registrations intact', () => {
  const routes = new RpcRouter()
  routes.register({ status: () => 'ready' })

  assert.throws(() => routes.register({
    list: () => ['conversation'],
    status: () => 'replaced',
  }), /already registered: status/)
  assert.throws(() => routes.invoke('list'), /Unknown RPC route/)
  assert.equal(routes.invoke('status'), 'ready')
  assert.throws(() => routes.invoke({ name: 'status' }), /Expected an RPC route name/)
})

test('routes belong to the registering plugin and can be removed manually', async () => {
  const root = new Context()
  const server = root.use(Rpc)
  const routes = await server
  routes.handle('native.example', () => 'native')

  let unregister
  const component = root.inject(['rpc'], (ctx) => {
    ctx.rpc.handle('echo', payload => payload)
    unregister = ctx.rpc.handle('temporary', () => 'first')
  })
  await component
  assert.equal(routes.invoke('echo', 'hello'), 'hello')
  assert.equal(routes.invoke('temporary'), 'first')
  unregister()

  const replacement = routes.handle('temporary', () => 'second')
  unregister()
  await component.dispose()
  assert.throws(() => routes.invoke('echo', 'hello'), /Unknown RPC route/)
  assert.equal(routes.invoke('native.example'), 'native')
  assert.equal(routes.invoke('temporary'), 'second')
  replacement()
  await server.dispose()
})

test('client subscriptions stop on unsubscribe or plugin disposal', async () => {
  const root = new Context()
  const listeners = new Set()
  const client = root.use(Rpc, {
    start: localStart(new RpcRouter()),
    subscribe(_topic, listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
  await client

  const received = []
  let unsubscribe
  const component = root.inject(['rpc'], (ctx) => {
    unsubscribe = ctx.rpc.on('updates', value => received.push(['view', value]))
    ctx.rpc.on('updates', value => received.push(['plugin', value]))
  })
  await component
  const publish = value => listeners.forEach(listener => listener(value))

  publish(1)
  unsubscribe()
  publish(2)
  await component.dispose()
  publish(3)
  assert.deepEqual(received, [['view', 1], ['plugin', 1], ['plugin', 2]])
  await client.dispose()
})


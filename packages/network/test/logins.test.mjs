import assert from 'node:assert/strict'
import { test } from 'node:test'
import Network from '../src/index.ts'
import Rpc from '@satoriapp/rpc'
import Satori, { Bot } from '@satorijs/core'
import { Context } from 'cordis'

class FixtureBot extends Bot {
  static inject = ['satori']
  constructor(ctx, config) {
    super(ctx, config, 'fixture')
    this.user = { id: config.user, credential: 'private' }
  }
}

test('Network follows adapter and service replacement without IM, stale accounts or credentials', { timeout: 2000 }, async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  root.provide('configTree', { label: name => name })
  const rpc = await root.use(Rpc)
  const provider = root.use(Network)
  await provider
  assert.deepEqual(await rpc.call('adapter.logins'), [])
  const call = rpc.call('adapter.logins', { watch: true })
  const watch = call[Symbol.asyncIterator]()
  t.after(() => watch.return())
  assert.deepEqual((await watch.next()).value, [])
  const source = root.use(Satori)
  await source
  const first = root.use(FixtureBot, { user: 'first' })
  const second = root.use(FixtureBot, { user: 'second' })
  await Promise.all([first, second])
  let current
  do {
    current = (await watch.next()).value
  } while (current.length < 2)
  assert.deepEqual(current.map(login => login.user.id), ['first', 'second'])
  assert.doesNotMatch(JSON.stringify(current), /private/)
  await first.dispose()
  assert.deepEqual((await watch.next()).value.map(login => login.user.id), ['second'])
  await source.dispose()
  assert.deepEqual((await watch.next()).value, [])
  await root.use(Satori)
  await second
  assert.deepEqual((await watch.next()).value.map(login => login.user.id), ['second'])
  const stopped = assert.rejects(call, /route removed/)
  await provider.dispose()
  await stopped
})

test('scoped Network grants work without RPC or WebUI services and end when the grant is removed', { timeout: 2000 }, async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const name = '@fixture/adapter-platform'
  const allowed = {
    id: 'accounts:fixture', name, adapter: true, state: 'active',
    config: { label: 'Work', credential: 'private' },
    schema: {
      uid: 0,
      refs: {
        0: { type: 'object', meta: {}, dict: { label: 1, credential: 2 } },
        1: { type: 'string', meta: {} },
        2: { type: 'string', meta: { role: 'secret' } },
      },
    },
  }
  const ungranted = { ...allowed, id: 'other-account' }
  let snapshot = { entries: [allowed, ungranted], catalog: [], services: {} }
  root.provide('configTree', { transactions: { snapshot: () => snapshot } })
  const scope = root.isolate('accountPermissions').isolate('networkAccounts')
  const grant = scope.use(ctx => {
    ctx.provide('accountPermissions', { [allowed.id]: { name, fields: ['label'] } })
  })
  await grant
  await scope.use(Network)
  assert.equal(root.get('networkAccounts'), undefined)
  const accounts = scope.get('networkAccounts')
  const permitted = await accounts('network.snapshot')
  assert.deepEqual(permitted.entries.map(({ id, config }) => [id, config]), [[allowed.id, { label: 'Work' }]])
  assert.doesNotMatch(JSON.stringify(permitted), /private|credential/)
  await assert.rejects(accounts('network.update', { id: allowed.id, config: { credential: 'forbidden' } }), { status: 403 })

  const watch = await accounts('network.snapshot', { watch: true })
  t.after(() => watch.return())
  assert.deepEqual((await watch.next()).value, permitted)
  snapshot = { ...snapshot, entries: [{ ...allowed, name: '@fixture/adapter-replacement' }, ungranted] }
  scope.emit('config/changed', snapshot)
  assert.deepEqual((await watch.next()).value.entries, [])

  const stopped = watch.next()
  await grant.dispose()
  assert.equal((await stopped).done, true)
  await assert.rejects(accounts('network.snapshot'), { status: 403 })
})

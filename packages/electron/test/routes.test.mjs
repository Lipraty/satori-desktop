import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from 'cordis'
import { DesktopRoutes } from '../src/routes.ts'

test('a conflicting route table leaves earlier registrations intact', () => {
  const routes = new DesktopRoutes()
  routes.register({ 'im.status': () => 'ready' })

  assert.throws(() => routes.register({
    'im.list': () => ['conversation'],
    'im.status': () => 'replaced',
  }), /already registered: im.status/)
  assert.throws(() => routes.call('im.list'), /Unknown desktop IPC route/)
  assert.equal(routes.call('im.status'), 'ready')
  assert.throws(() => routes.call({ name: 'im.status' }), /Expected a desktop IPC route name/)
})

test('disposing a component removes only its routes and allows re-registration', async () => {
  const routes = new DesktopRoutes()
  const root = new Context()
  routes.register({ 'native.example': () => 'native' })

  const component = root.use(() => routes.register({ 'im.echo': payload => payload }))
  await component
  assert.equal(routes.call('im.echo', 'hello'), 'hello')
  await component.dispose()
  assert.throws(() => routes.call('im.echo', 'hello'), /Unknown desktop IPC route/)
  assert.equal(routes.call('native.example'), 'native')

  const unregister = routes.register({ 'im.echo': () => 'first' })
  unregister()
  const cleanup = routes.register({ 'im.echo': () => 'second' })
  unregister()
  assert.equal(routes.call('im.echo'), 'second')
  cleanup()
})

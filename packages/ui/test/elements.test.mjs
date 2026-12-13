import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from 'cordis'
import { watchSyncEffect } from 'vue'
import { createElementRegistry } from '../ui/composables/context.ts'

test('a duplicate element contribution takes over only when the first one is withdrawn', async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const registry = createElementRegistry(root)
  const renderer = () => null
  const seen = []
  t.after(watchSyncEffect(() => seen.push(registry.get('qqnt:face')?.preview?.({}))))
  const mount = label => root.inject(['element'], ctx => {
    ctx.element('qqnt:face', renderer, () => label)
  })
  const first = mount('first')
  await first
  const second = mount('second')
  await second
  assert.deepEqual(seen, [undefined, 'first'])
  await first.dispose()
  assert.equal(registry.get('qqnt:face')?.ctx, second.ctx)
  await second.dispose()
  assert.deepEqual(seen, [undefined, 'first', 'second', undefined])
})

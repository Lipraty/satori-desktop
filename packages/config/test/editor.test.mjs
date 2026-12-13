import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, shallowRef } from 'vue'
import { filterEntries, indexEntries } from '../ui/editor.ts'
import { useConfigEditor } from '../ui/useConfigEditor.ts'

test('a plugin search keeps the matching entry’s group ancestry', () => {
  const group = { id: 'settings', name: '@cordisjs/group', isGroup: true, parent: null }
  const nested = { id: 'nested', name: '@cordisjs/group', isGroup: true, parent: group.id }
  const sqlite = { id: 'sqlite-profile', name: 'plugin-sqlite', label: 'SQLite Storage', parent: nested.id }
  const peer = { id: 'unrelated', name: 'plugin-else', parent: nested.id }
  const { children } = indexEntries([group, nested, sqlite, peer])
  assert.deepEqual(filterEntries(children, 'sqlite stor'), new Map([
    [null, [group]], [group.id, [nested]], [nested.id, [sqlite]],
  ]))
})

const watchedTree = (...entries) => ({ entries, catalog: [], services: {} })

test('a late config write response cannot restore a plugin removed from the watched tree', async t => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const entry = { id: 'plugin', name: '@fixture/plugin', parent: null }
  const value = shallowRef(watchedTree(entry))
  const editor = scope.run(() => useConfigEditor({}, { value, error: shallowRef() }))
  const pending = Promise.withResolvers()
  const saved = editor.mutate(entry.id, () => pending.promise)
  value.value = watchedTree()
  pending.resolve({ ok: true, snapshot: watchedTree({ ...entry, disabled: true }) })
  await saved
  assert.equal(editor.index.value.byId.has(entry.id), false)
})

test('retains a draft through a watch reconnect but does not apply it to a replacement plugin', t => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const entry = { id: 'target', name: '@satoriapp/adapter-sap', parent: null }
  const value = shallowRef(watchedTree(entry))
  const editor = scope.run(() => useConfigEditor({}, { value, error: shallowRef() }))

  editor.updateConfig(entry.id, { endpoint: 'https://example.test' })
  value.value = undefined
  value.value = watchedTree(entry)
  assert.ok(editor.dirtyConfig.value.has(entry.id))

  value.value = watchedTree({ ...entry, name: '@satoriapp/im' })
  assert.equal(editor.dirtyConfig.value.has(entry.id), false)
})

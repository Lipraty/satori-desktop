import assert from 'node:assert/strict'
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse, stringify } from 'yaml'
import { migrateConfig } from '../migrate.js'

test('migrates nested legacy entries without recreating removed UI declarations', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'satori-preset-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'satori.yml')
  await writeFile(path, stringify([
    { id: 'group', name: '@cordisjs/group', config: [
      { id: 'sqlite', name: '@satoriapp/im-server/sqlite', config: { filename: 'messages.sqlite', wal: false, extra: true } },
      { id: 'custom-chat', name: '@satoriapp/chat', disabled: true },
      { id: 'qqnt', name: '@satorijs/adapter-crossgram-qqnt', config: { token: 'private' } },
      { id: 'actions', name: '@satoriapp/satori' },
    ] },
    { id: 'settings', name: './custom.mjs' },
    { id: 'im-server', name: '@satoriapp/im-server', config: { peer: 'legacy' } },
    { id: 'media', name: '@satoriapp/im-server/media', config: { quota: 42 } },
  ]))
  await migrateConfig(path)
  const migrated = parse(await readFile(path, 'utf8'))
  const group = migrated.find(entry => entry.id === 'group')
  assert.deepEqual(group.config, [
    { id: 'sqlite', name: '@satoriapp/im/sqlite', config: { path: 'messages.sqlite', extra: true } },
    { id: 'custom-chat', name: '@satoriapp/chat', disabled: true },
    { id: 'qqnt', name: '@satoriapp/adapter-crossgram-qqnt', config: { token: 'private' } },
  ])
  assert.deepEqual(migrated.filter(entry => entry.name === '@satoriapp/chat').map(entry => entry.id), [])
  assert.deepEqual(migrated.find(entry => entry.id === 'im-server'), {
    id: 'im-server', name: '@satoriapp/im', config: { media: { quota: 42 } },
  })
  assert.equal(migrated.find(entry => entry.id === 'settings').name, './custom.mjs')
  const addedSettings = migrated.find(entry => entry.name === '@satoriapp/settings')
  assert.ok(addedSettings && addedSettings.id !== 'settings')
  const edited = stringify(migrated.filter(entry => entry.name !== '@satoriapp/network' && entry.id !== addedSettings.id))
  await writeFile(path, edited)
  await migrateConfig(path)
  assert.equal(await readFile(path, 'utf8'), edited)
})

test('v1 keeps its previously host-provided UI without reinstalling removed pages', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'satori-preset-v1-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'satori.yml')
  await writeFile(`${path}.preset-v1`, '')
  await writeFile(path, '[]')
  await migrateConfig(path)
  const names = parse(await readFile(path, 'utf8')).map(entry => entry.name)
  assert.ok(['@satoriapp/rpc', '@satoriapp/ui/server', '@satoriapp/ui/shell'].every(name => names.includes(name)))
  assert.equal(names.some(name => [
    '@satoriapp/chat', '@satoriapp/chat/person', '@satoriapp/adapter-crossgram-qqnt/login',
    '@satoriapp/network', '@satoriapp/settings',
  ].includes(name)), false)
})

test('a repeated desktop migration does not recreate a removed window', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'satori-home-v5-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'satori.yml')
  await writeFile(`${path}.preset-v5`, '')
  await writeFile(path, '[]')
  await migrateConfig(path, { desktop: true })
  const migrated = parse(await readFile(path, 'utf8'), { logLevel: 'silent' })
  assert.ok(migrated.some(entry => entry.name === '@satoriapp/desktop'))
  const edited = stringify(migrated.filter(entry => entry.name !== '@satoriapp/desktop'))
  await writeFile(path, edited)
  await migrateConfig(path, { desktop: true })
  assert.equal(await readFile(path, 'utf8'), edited)
})

test('v4 migrates stored RPC service overrides without rewriting plugin configuration', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'satori-preset-v4-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'satori.yml')
  await writeFile(`${path}.preset-v4`, '')
  await writeFile(path, stringify([
    { id: 'group', name: '@cordisjs/group', inject: ['rpcServer', 'rpcClient', 'other'],
      isolate: { rpcServer: 'realm', other: true }, config: [
        { id: 'chat', name: '@satoriapp/chat', inject: { rpcServer: null, other: false },
          intercept: { rpcServer: true, other: false }, config: { rpcServer: 'unchanged', rpcClient: { nested: true } } },
        { id: 'network', name: '@satoriapp/network', inject: ['rpc', 'rpcClient', 'custom'],
          isolate: { rpc: 'selected', rpcClient: 'old', other: true } },
        { id: 'legacy', name: '@satoriapp/im-server', config: { peer: 'keep' } },
      ] },
  ]))

  await migrateConfig(path)
  const group = parse(await readFile(path, 'utf8')).find(entry => entry.id === 'group')
  assert.deepEqual(group.inject, ['rpc', 'other'])
  assert.deepEqual(group.isolate, { rpc: 'realm', other: true })
  const chat = group.config.find(entry => entry.id === 'chat')
  assert.deepEqual(chat.inject, { rpc: null, other: false })
  assert.deepEqual(chat.intercept, { rpc: true, other: false })
  assert.deepEqual(chat.config, { rpcServer: 'unchanged', rpcClient: { nested: true } })
  const network = group.config.find(entry => entry.id === 'network')
  assert.deepEqual([group.name, chat.name, network.name], ['@cordisjs/group', '@satoriapp/chat', '@satoriapp/network'])
  assert.deepEqual(network.inject, ['rpc', 'custom'])
  assert.deepEqual(network.isolate, { rpc: 'selected', other: true })
  const legacy = group.config.find(entry => entry.id === 'legacy')
  assert.deepEqual([legacy.name, legacy.config], ['@satoriapp/im-server', { peer: 'keep' }])
})

test('v3 upgrades nested IM declarations atomically without restoring removed plugins', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'satori-preset-v3-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'satori.yml')
  await writeFile(`${path}.preset-v3`, '')
  const original = stringify([
    { id: 'group', name: '@cordisjs/group', config: [
      { id: 'saved-sqlite', name: '@satoriapp/im-server/sqlite', config: { path: 'custom/history.sqlite' } },
      { id: 'im-server', name: '@satoriapp/im-server', disabled: true },
      { id: 'old-actions', name: '@satoriapp/satori' },
    ] },
    { id: 'gateway', name: '@satorijs/plugin-server' },
  ])
  await writeFile(path, original)
  const before = await open(path, 'r')
  t.after(() => before.close())
  await migrateConfig(path)
  assert.equal(await before.readFile('utf8'), original)
  const result = parse(await readFile(path, 'utf8'))
  assert.deepEqual(result.map(entry => entry.id), ['group', 'gateway'])
  assert.equal(result.find(entry => entry.id === 'gateway').name, '@satorijs/plugin-server')
  assert.deepEqual(result.find(entry => entry.id === 'group').config, [
    { id: 'saved-sqlite', name: '@satoriapp/im/sqlite', config: { path: 'custom/history.sqlite' } },
    { id: 'im-server', name: '@satoriapp/im', disabled: true },
  ])
})

test('moves the legacy SQLite driver to IM without losing its saved path', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'satori-preset-sqlite-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'satori.yml')
  await writeFile(path, stringify([
    { id: 'storage', name: '@cordisjs/database-sqlite', disabled: true,
      config: { filename: 'old/history.sqlite', wal: false } },
  ]))
  await migrateConfig(path)
  const migrated = parse(await readFile(path, 'utf8'))
  assert.deepEqual(migrated.find(entry => entry.id === 'storage'), {
    id: 'storage', name: '@satoriapp/im/sqlite', disabled: true, config: { path: 'old/history.sqlite' },
  })
  assert.ok(migrated.some(entry => entry.name === '@cordisjs/database'))
})

test('leaves an invalid manifest untouched and retries after it is repaired', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'satori-preset-invalid-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'satori.yml')
  const invalid = '- id: [\n'
  await writeFile(path, invalid)
  await migrateConfig(path)
  assert.equal(await readFile(path, 'utf8'), invalid)

  await writeFile(path, '- id: im-server\n  name: "@satoriapp/im-server"\n')
  await migrateConfig(path)
  assert.deepEqual(parse(await readFile(path, 'utf8')).find(entry => entry.id === 'im-server'),
    { id: 'im-server', name: '@satoriapp/im' })
})

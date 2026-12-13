import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { client, entry, startFixtureServer, until } from './support.mjs'

test('upgrades saved adapter and SQLite settings without enabling a disabled bridge', { timeout: 5000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'satori-config-migration-'))
  const path = join(dataDir, 'satori.yml')
  let server
  t.after(async () => {
    await server?.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  await writeFile(join(dataDir, '.satori-migrate'), '')
  await writeFile(path, `
- id: listener
  name: '@cordisjs/server'
  config: { port: 0 }
- id: web-ui
  name: '@satoriapp/web'
- id: http
  name: '@cordisjs/http'
- id: satori
  name: '@satorijs/core'
  inject: ['std:http']
- id: sqlite
  name: '@satoriapp/im-server/sqlite'
  config:
    filename: db/history.sqlite
    wal: false
- id: media
  name: '@satoriapp/im-server/media'
  config:
    maxBytesMiB: 64
    ttlHours: 2
- id: im-server
  name: '@satoriapp/im-server'
  config:
    peer: old-peer
- id: satori-actions
  name: '@satoriapp/satori'
- id: bridge
  name: '@satorijs/adapter-crossgram-qqnt'
  disabled: true
  config:
    endpoint: http://127.0.0.1:1
    token: fixture-secret
`)
  server = await startFixtureServer({ dataDir })
  const app = client(server.url, t.signal)
  const snapshot = await until(async () => {
    const config = await app.call('config.snapshot')
    if (entry(config, 'sqlite')?.state === 'active' && entry(config, 'im-server')?.state === 'active') return config
  }, t.signal)
  assert.ok((await stat(join(dataDir, 'db/history.sqlite'))).isFile())
  assert.deepEqual(await app.call('conversation.list'), [])
  assert.equal(entry(snapshot, 'bridge').state, 'stopped')
  assert.deepEqual(entry(snapshot, 'bridge').config.token, { $secret: 'keep' })
  const { maxBytesMiB, ttlHours } = entry(snapshot, 'im-server').config.media
  assert.deepEqual([maxBytesMiB, ttlHours], [64, 2])
})

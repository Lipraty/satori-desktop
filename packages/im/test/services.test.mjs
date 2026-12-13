import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import Database from '@cordisjs/database'
import ImSQLite from '@satoriapp/im/sqlite'
import Fs from '@cordisjs/fs'
import NodeFs from '@cordisjs/fs-node'
import { parseInternalMediaPath } from '@satoriapp/protocol'
import Satori, { Bot } from '@satorijs/core'
import { Context } from 'cordis'
import { createMessageAssets, MessageAssetsConfig } from '../src/media/assets.ts'
import { MessageStore } from '../src/persistence/store.ts'

async function dataContext(t) {
  const directory = await mkdtemp(join(tmpdir(), 'satori-services-'))
  const fiber = new Context().use(async ctx => {
    await ctx.use(Fs, { baseUrl: pathToFileURL(directory + sep).href })
    await ctx.use(NodeFs)
  })
  t.after(async () => {
    await fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await fiber
  return fiber.ctx
}

test('the nested SQLite file retains Chat history when the driver restarts', async t => {
  const ctx = await dataContext(t)
  await ctx.use(Database)
  const config = { path: 'db/messages.sqlite' }
  const first = ctx.use(ImSQLite, config)
  await first
  const scope = { selfId: 'fixture', platform: 'test', channelId: 'history' }
  const store = new MessageStore(ctx.get('database'))
  await store.initialize()
  await store.ingestBatch(scope, [{ id: 'one', user: { id: 'alice' }, content: 'Hello', createdAt: 1 }])
  await first.dispose()

  await ctx.use(ImSQLite, config)
  const reopened = new MessageStore(ctx.get('database'))
  await reopened.initialize()
  assert.equal((await reopened.getMessage(scope, 'one')).content, 'Hello')
})

test('message assets resolve a bot route and follow their owner lifecycle', async t => {
  const ctx = await dataContext(t)
  await ctx.use(Satori)
  const started = Promise.withResolvers()
  class FixtureBot extends Bot {
    static inject = ['satori']
    constructor(ctx, config) {
      super(ctx, config, 'test')
      this.user = { id: 'media-bot' }
      this.defineInternalRoute('/asset', async req => new Response(`${config.token}:${req.query.get('q')}`, {
        headers: { 'Content-Type': 'image/png' },
      }))
      this.defineInternalRoute('/pending', async req => {
        started.resolve()
        await new Promise((resolve, reject) => {
          req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true })
        })
      })
    }
  }
  let bot = ctx.use(FixtureBot, { token: 'first' })
  await bot
  let openMedia
  const owner = ctx.inject(['satori', 'std:fs'], ctx => {
    openMedia = createMessageAssets(ctx, MessageAssetsConfig({}))
  })
  await owner
  const target = parseInternalMediaPath('/media/internal/test/media-bot/asset', '?q=a%2Fb')
  const first = await openMedia(target)
  assert.equal(await readFile(first.filePath, 'utf8'), 'first:a/b')
  first.release()
  await bot.dispose()
  bot = ctx.use(FixtureBot, { token: 'second' })
  await bot
  const second = await openMedia(target)
  assert.equal(await readFile(second.filePath, 'utf8'), 'second:a/b')
  second.release()
  const pending = openMedia(parseInternalMediaPath('/media/internal/test/media-bot/pending'))
  await started.promise
  const aborted = assert.rejects(pending, { name: 'AbortError' })
  await owner.dispose()
  await aborted
})

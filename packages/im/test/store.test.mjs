import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import Database from '@cordisjs/database'
import Fs from '@cordisjs/fs'
import NodeFs from '@cordisjs/fs-node'
import { Context } from 'cordis'
import { SyncFlag } from '@satoriapp/protocol'
import ImSQLite from '@satoriapp/im/sqlite'
import { MessageStore } from '../src/persistence/store.ts'
import { MAX_SEQ } from '../src/sequence.ts'
import { Timeline } from '../src/timeline/history.ts'

const scope = { selfId: 'self', platform: 'test', channelId: 'inbox' }
const timestamp = 2 ** 41 // Its encoded sequence exceeds Number.MAX_SAFE_INTEGER.
const message = (id, offset = 0) => ({ id, user: { id: 'alice' }, content: id, createdAt: timestamp + offset })
const flags = messages => messages.map(row => [row.id, row.syncFlag])

async function spanIds(store, scope) {
  const result = []
  for (let span = (await store.spans(scope)).head; span; span = span.next) {
    result.push(span.data.map(row => row.id))
  }
  return result
}

async function openStore(t) {
  const directory = await mkdtemp(join(tmpdir(), 'satori-messages-'))
  const path = join(directory, 'im.sqlite')
  let fiber
  t.after(async () => {
    await fiber?.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  return async (setup, initialize = true) => {
    await fiber?.dispose()
    if (setup) {
      using db = new DatabaseSync(path)
      setup(db)
    }
    fiber = new Context().use(async ctx => {
      await ctx.use(Fs, { baseUrl: pathToFileURL(directory + '/').href })
      await ctx.use(NodeFs)
      await ctx.use(Database)
      await ctx.use(ImSQLite, { path: 'im.sqlite' })
    })
    await fiber
    const store = new MessageStore(fiber.ctx.get('database'))
    if (initialize) await store.initialize()
    return store
  }
}

test('channels with shared IDs are scoped by login and platform, and can be renamed', async (t) => {
  const open = await openStore(t)
  const store = await open()
  const first = { ...scope, selfName: 'Me', channelName: 'Inbox' }
  const channels = [
    first,
    { ...first, channelId: 'lounge', channelName: 'Lounge' },
    { ...first, platform: 'other', channelName: 'Other platform' },
    { ...first, selfId: 'other', channelName: 'Other login' },
  ]
  for (const channel of channels) await store.rememberChannel(channel)
  await store.rememberChannel({ ...first, channelName: 'Renamed' })
  assert.deepEqual((await (await open()).initialize()).map(({ selfId, platform, channelId, channelName }) => {
    return [selfId, platform, channelId, channelName]
  }), [
    ['other', 'test', 'inbox', 'Other login'],
    ['self', 'other', 'inbox', 'Other platform'],
    ['self', 'test', 'inbox', 'Renamed'],
    ['self', 'test', 'lounge', 'Lounge'],
  ])
})

test('legacy peer-keyed channels migrate without altering cached messages', async (t) => {
  const open = await openStore(t)
  const store = await open()
  const saved = await store.ingestBatch(scope, [message('old'), message('deleted', 1)])
  await store.markDead(scope, 'deleted')
  const migrated = await open(db => db.exec(`
    DELETE FROM im_store_meta;
    UPDATE messages SET source_id = 'https://sp.example';
    DROP TABLE chat_channels;
    CREATE TABLE chat_channels (
      source_id TEXT NOT NULL, peer TEXT NOT NULL, platform TEXT NOT NULL,
      account_id TEXT NOT NULL, account_name TEXT NOT NULL, channel_id TEXT NOT NULL, channel_name TEXT NOT NULL,
      kind TEXT, last_read_seq INTEGER, pinned INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (source_id, peer)
    );
    INSERT INTO chat_channels VALUES ('https://sp.example', 'alice', 'test', 'self', 'Me', 'inbox', 'Inbox', 'direct', ${saved[0].seq}, 1);
    INSERT INTO chat_channels VALUES ('https://sp.example', 'bob', 'test', 'self', 'Me', 'lounge', 'Lounge', 'direct', NULL, 0);
  `))
  assert.deepEqual((await migrated.initialize()).map(({ channelId, peer }) => [channelId, peer]), [
    ['inbox', 'alice'], ['lounge', 'bob'],
  ])
  const reopened = await open()
  assert.equal((await reopened.conversationStates([scope]))[0].pinned, true)
  assert.deepEqual((await reopened.listMessages(scope, { includeDead: true })).data.map(({ id, seq, dead }) => [id, seq, dead]), [
    ['old', saved[0].seq, false], ['deleted', saved[1].seq, true],
  ])
})

test('peer-keyed channels that collapse to the same channel fail without losing either row', async t => {
  const open = await openStore(t)
  const setup = db => db.exec(`
    CREATE TABLE chat_channels (
      source_id TEXT NOT NULL, peer TEXT NOT NULL, platform TEXT NOT NULL,
      account_id TEXT NOT NULL, account_name TEXT NOT NULL, channel_id TEXT NOT NULL, channel_name TEXT NOT NULL,
      PRIMARY KEY (source_id, peer)
    );
    INSERT INTO chat_channels VALUES ('legacy', 'alice', 'test', 'self', 'Me', 'inbox', 'First');
    INSERT INTO chat_channels VALUES ('legacy', 'bob', 'test', 'self', 'Me', 'inbox', 'Second');
  `)
  await assert.rejects(open(setup), /unique constraint/i)
  await assert.rejects(open(db => {
    const rows = db.prepare('SELECT peer, channel_name FROM chat_channels ORDER BY peer').all()
    assert.deepEqual(rows.map(row => [row.peer, row.channel_name]), [['alice', 'First'], ['bob', 'Second']])
  }), /unique constraint/i)
})

function seedLegacyReads(db, reads) {
  db.exec(`CREATE TABLE chat_reads (
    source_id TEXT NOT NULL, platform TEXT NOT NULL, channel_id TEXT NOT NULL,
    last_read_seq INTEGER, PRIMARY KEY (source_id, platform, channel_id)
  )`)
  const insert = db.prepare('INSERT INTO chat_reads VALUES (?, ?, ?, ?)')
  for (const [scope, seq] of reads) insert.run(scope.sourceId, scope.platform, scope.channelId, BigInt(seq))
}

test('startup migrates legacy sources using the saved login and keeps read positions', async t => {
  const open = await openStore(t)
  let store = await open()
  const channel = { ...scope, selfName: 'Me', channelName: 'Inbox' }
  const unrelated = { ...channel, platform: 'other' }
  await store.rememberChannel(channel)
  await store.rememberChannel(unrelated)
  const original = await store.ingestBatch(channel, [message('one'), message('two', 1)])
  const untouched = await store.ingestBatch(unrelated, [message('separate')])
  const legacySource = JSON.stringify(['custom-chat', 'self'])
  store = await open(db => {
    db.exec('DELETE FROM im_store_meta')
    for (const table of ['messages', 'chat_channels']) {
      db.prepare(`UPDATE ${table} SET source_id = ? WHERE source_id = ? AND platform = 'test'`)
        .run(legacySource, JSON.stringify(['self']))
    }
    seedLegacyReads(db, [
      [{ sourceId: legacySource, ...scope }, original[0].seq],
      [{ sourceId: JSON.stringify(['self']), ...unrelated }, untouched[0].seq],
    ])
  })
  assert.deepEqual((await store.initialize()).map(({ selfId, platform }) => [selfId, platform]), [
    ['self', 'other'], ['self', 'test'],
  ])
  assert.deepEqual((await store.listMessages(channel)).data.map(({ id, uid }) => [id, uid]), [
    ['one', original[0].uid], ['two', original[1].uid],
  ])
  assert.deepEqual(await spanIds(store, channel), [['one', 'two']])
  assert.deepEqual((await store.listMessages(unrelated)).data.map(row => row.id), ['separate'])
  assert.equal(await store.unreadCount(channel), 1)
  store = await open()
  assert.equal(await store.unreadCount(channel), 1)
})

test('legacy read marks survive for channels remembered after migration', async t => {
  const open = await openStore(t)
  let store = await open()
  const known = { ...scope, selfName: 'Me', channelName: 'Inbox' }
  const archive = { ...known, channelId: 'archive', channelName: 'Archive' }
  await store.rememberChannel(known)
  const [read] = await store.ingestBatch(archive, [message('read'), message('unread', 1)])
  const legacy = JSON.stringify(['adapter', 'self'])
  store = await open(db => {
    db.exec('DELETE FROM im_store_meta')
    for (const table of ['messages', 'chat_channels']) db.prepare(`UPDATE ${table} SET source_id = ?`).run(legacy)
    seedLegacyReads(db, [[{ ...archive, sourceId: legacy }, read.seq]])
  })
  await store.rememberChannel(archive)
  assert.equal(await store.unreadCount(archive), 1)
  store = await open()
  assert.equal(await store.unreadCount(archive), 1)
})

test('legacy source names that match another login key never mix their histories or read marks', async t => {
  const open = await openStore(t)
  let store = await open()
  const first = { ...scope, selfName: 'Me', channelName: 'First' }
  const second = { ...scope, selfId: 'other', selfName: 'Other', channelName: 'Second' }
  await store.rememberChannel(first)
  await store.rememberChannel(second)
  const [read] = await store.ingestBatch(first, [message('first', 9)])
  await store.markRead(first, BigInt(read.seq))
  await store.ingestLive(second, message('one', 1))
  await store.ingestLive(second, message('two', 2))
  const firstKey = JSON.stringify(['self'])
  const secondKey = JSON.stringify(['other'])
  store = await open(db => {
    db.exec('DELETE FROM im_store_meta')
    for (const table of ['messages', 'chat_channels']) {
      const update = db.prepare(`UPDATE ${table} SET source_id = ? WHERE source_id = ?`)
      update.run('temporary-source', firstKey)
      update.run(firstKey, secondKey)
      update.run(secondKey, 'temporary-source')
    }
    seedLegacyReads(db, [[{ ...first, sourceId: secondKey }, read.seq]])
  })
  assert.deepEqual((await store.listMessages(first)).data.map(row => row.id), ['first'])
  assert.deepEqual((await store.listMessages(second)).data.map(row => row.id), ['one', 'two'])
  assert.equal(await store.unreadCount(first), 0)
  assert.equal(await store.unreadCount(second), 2)
  store = await open()
  assert.equal(await store.unreadCount(second), 2)
})

test('adapter histories merge without losing sequence collisions, tombstones, pins or read marks', async t => {
  const open = await openStore(t)
  let store = await open()
  const olderScope = { ...scope, selfId: 'temporary-old', selfName: 'Me', channelName: 'Old inbox' }
  const channel = { ...scope, selfName: 'Me', channelName: 'Current inbox' }
  await store.rememberChannel(olderScope)
  await store.rememberChannel(channel)
  const older = await store.ingestBatch(olderScope, [
    message('same'), message('sequence-conflict', 1), message('before', 2), message('old-end', 3),
  ])
  await store.markDead(olderScope, 'same')
  await store.setPinned(olderScope, true)
  const newer = await store.ingestBatch(channel, [
    { ...message('same'), content: 'canonical copy' }, message('canonical', 1), message('new-end', 4),
  ])
  await store.markRead(olderScope, BigInt(older[3].seq))
  await store.markRead(channel, BigInt(newer[1].seq))
  const oldSource = JSON.stringify(['im-server', 'self'])
  const newSource = JSON.stringify(['adapter-satori', 'self'])
  store = await open(db => {
    db.exec('DELETE FROM im_store_meta')
    for (const table of ['messages', 'chat_channels']) {
      const update = db.prepare(`UPDATE ${table} SET source_id = ? WHERE source_id = ?`)
      update.run(oldSource, JSON.stringify(['temporary-old']))
      update.run(newSource, JSON.stringify(['self']))
    }
    db.prepare('UPDATE chat_channels SET account_id = ? WHERE source_id = ?').run('self', oldSource)
    seedLegacyReads(db, [
      [{ ...scope, sourceId: oldSource }, older[2].seq],
      [{ ...scope, sourceId: newSource }, newer[1].seq],
    ])
  })
  assert.deepEqual((await store.initialize()).map(({ selfId, channelName }) => [selfId, channelName]), [
    ['self', 'Current inbox'],
  ])
  const { data } = await store.listMessages(channel, { includeDead: true })
  assert.deepEqual(data.map(({ id }) => id), ['same', 'canonical', 'sequence-conflict', 'before', 'old-end', 'new-end'])
  assert.deepEqual([data[0].uid, data[0].dead, data[0].content, data[2].uid],
    [newer[0].uid, true, 'canonical copy', older[1].uid])
  assert.deepEqual(await spanIds(store, channel), [
    ['same', 'canonical'], ['sequence-conflict', 'before', 'old-end'], ['new-end'],
  ])
  store = await open()
  const [state] = await store.conversationStates([channel])
  assert.deepEqual([state.pinned, state.unreadCount], [true, 1])
})

test('a collision can reuse the staged position of a duplicate observation', async t => {
  const open = await openStore(t)
  let store = await open()
  const old = { ...scope, selfId: 'temporary-old', selfName: 'Me', channelName: 'Old' }
  const current = { ...scope, selfName: 'Me', channelName: 'Current' }
  await store.rememberChannel(old)
  await store.rememberChannel(current)
  const [legacy] = await store.ingestBatch(old, [message('legacy'), message('shared')])
  const [canonical, shared] = await store.ingestBatch(current, [message('canonical'), message('shared')])
  store = await open(db => {
    db.exec('DELETE FROM im_store_meta')
    db.prepare('UPDATE messages SET seq = ? WHERE uid = ?').run(BigInt(shared.seq) + 1n, BigInt(shared.uid))
    for (const table of ['messages', 'chat_channels']) {
      const update = db.prepare(`UPDATE ${table} SET source_id = ? WHERE source_id = ?`)
      update.run(JSON.stringify(['im-server', 'self']), JSON.stringify(['temporary-old']))
      update.run(JSON.stringify(['adapter', 'self']), JSON.stringify(['self']))
    }
    db.prepare('UPDATE chat_channels SET account_id = ? WHERE source_id = ?')
      .run('self', JSON.stringify(['im-server', 'self']))
  })
  assert.deepEqual((await store.listMessages(current)).data.map(({ id, uid }) => [id, uid]), [
    ['canonical', canonical.uid], ['legacy', legacy.uid], ['shared', shared.uid],
  ])
})

test('a read watermark follows its message when a colliding sequence is reassigned', async t => {
  const open = await openStore(t)
  let store = await open()
  const old = { ...scope, selfId: 'temporary-old', selfName: 'Me', channelName: 'Old' }
  const current = { ...scope, selfName: 'Me', channelName: 'Current' }
  await store.rememberChannel(old)
  await store.rememberChannel(current)
  const [read] = await store.ingestBatch(old, [message('read')])
  await store.markRead(old, BigInt(read.seq))
  await store.ingestBatch(current, [message('collision'), message('unread', 1)])
  store = await open(db => {
    db.exec('DELETE FROM im_store_meta')
    for (const table of ['messages', 'chat_channels']) {
      const update = db.prepare(`UPDATE ${table} SET source_id = ? WHERE source_id = ?`)
      update.run(JSON.stringify(['im-server', 'self']), JSON.stringify(['temporary-old']))
      update.run(JSON.stringify(['adapter', 'self']), JSON.stringify(['self']))
    }
    db.prepare('UPDATE chat_channels SET account_id = ? WHERE source_id = ?')
      .run('self', JSON.stringify(['im-server', 'self']))
  })
  assert.equal(await store.unreadCount(current), 1)
  store = await open()
  assert.equal(await store.unreadCount(current), 1)
})

test('a legacy NOT NULL cache retains a sequence-colliding recall and both UIDs', async t => {
  const open = await openStore(t)
  const oldSource = JSON.stringify(['im-server', 'self'])
  const newSource = JSON.stringify(['adapter-satori', 'self'])
  const seq = (BigInt(timestamp) << 12n) | 2048n
  let store = await open(db => {
    db.exec(`
      CREATE TABLE messages (
        uid INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id TEXT NOT NULL, platform TEXT NOT NULL, channel_id TEXT NOT NULL,
        id TEXT NOT NULL, seq INTEGER NOT NULL, sync_flag INTEGER NOT NULL, dead INTEGER NOT NULL DEFAULT 0,
        user_id TEXT NOT NULL, user_name TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL,
        updated_at INTEGER, UNIQUE (source_id, platform, channel_id, id)
      );
      CREATE UNIQUE INDEX legacy_messages_order ON messages (source_id, platform, channel_id, seq);
      CREATE INDEX legacy_messages_recent ON messages (created_at DESC) WHERE dead = 0;
      CREATE TABLE chat_channels (
        source_id TEXT NOT NULL, platform TEXT NOT NULL, channel_id TEXT NOT NULL,
        account_id TEXT NOT NULL, account_name TEXT NOT NULL, channel_name TEXT NOT NULL,
        PRIMARY KEY (source_id, platform, channel_id)
      );
    `)
    const channel = db.prepare('INSERT INTO chat_channels VALUES (?, ?, ?, ?, ?, ?)')
    channel.run(oldSource, 'test', 'inbox', 'self', 'Me', 'Inbox')
    channel.run(newSource, 'test', 'inbox', 'self', 'Me', 'Inbox')
    const insert = db.prepare(`INSERT INTO messages
      (uid, source_id, platform, channel_id, id, seq, sync_flag, dead, user_id, user_name, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'alice', 'Alice', ?, ?)`)
    insert.run(10, oldSource, 'test', 'inbox', 'recalled', seq, SyncFlag.ISOLATED, 1, 'recalled', timestamp)
    insert.run(20, newSource, 'test', 'inbox', 'kept', seq, SyncFlag.ISOLATED, 0, 'kept', timestamp)
    db.exec("UPDATE sqlite_sequence SET seq = 100 WHERE name = 'messages'")
  })
  assert.ok(BigInt(await store.markDead(scope, 'unknown')) > 100n)
  store = await open()
  await store.ingestHistory(scope, [message('kept'), message('recalled')])
  const { data } = await store.listMessages(scope, { includeDead: true })
  assert.deepEqual(data.map(({ id, uid, dead }) => [id, uid, dead]), [['kept', '20', false], ['recalled', '10', true]])
  assert.deepEqual((await store.listMessages(scope)).data.map(row => row.id), ['kept'])
})

test('message and channel resources survive updates and reopen in the conversation snapshot', async t => {
  const open = await openStore(t)
  let store = await open()
  const channel = { ...scope, selfName: 'Me', channelName: 'Group',
    channel: { id: 'inbox', type: 0, parentId: 'parent', name: 'Group' } }
  await store.rememberChannel(channel)
  await store.rememberChannel({ ...channel, channel: { id: 'inbox', type: 0 } })
  const member = { nick: 'Alice in group', roles: [{ id: 'admin', permissions: 2n ** 60n }] }
  const guild = { id: 'guild', name: 'Original guild' }
  const [original] = await store.ingestBatch(channel, [{
    ...message('last'), user: { id: 'alice', name: 'Alice' }, member, guild, updatedAt: timestamp + 5,
  }])
  await store.ingestHistory(channel, [{
    ...message('last'), user: { id: 'alice', avatar: 'avatar' }, member: { title: 'Moderator' }, guild: { id: 'guild' },
  }])
  store = await open()
  const [cached] = await store.initialize()
  assert.deepEqual(cached.channel, channel.channel)
  const [state] = await store.conversationStates([channel])
  const restored = await store.getMessage(channel, 'last')
  assert.deepEqual(state.lastMessage, restored)
  assert.equal(restored.uid, original.uid)
  assert.deepEqual(restored.user, { id: 'alice', name: 'Alice', avatar: 'avatar' })
  assert.deepEqual(restored.member, { ...member, title: 'Moderator' })
  assert.deepEqual(restored.guild, guild)
})

test('orphaned legacy observations with no verified login fail without modifying the database', async t => {
  const open = await openStore(t)
  let store = await open()
  await store.ingestBatch(scope, [message('orphan')])
  store = await open(db => {
    db.exec("DELETE FROM im_store_meta; UPDATE messages SET source_id = 'legacy-without-login'")
  }, false)
  await assert.rejects(store.initialize(), /cannot determine login identity/i)
  await open(db => {
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE source_id = 'legacy-without-login'").get().count, 1)
  }, false)
})

test('ambiguous legacy source identities fail rather than assigning history to either login', async t => {
  const open = await openStore(t)
  let store = await open()
  const a = { ...scope, selfName: 'Me', channelName: 'Inbox' }
  const b = { ...a, selfId: 'another', channelId: 'other' }
  await store.rememberChannel(a)
  await store.rememberChannel(b)
  await store.ingestBatch(a, [message('private')])
  store = await open(db => {
    db.exec("DELETE FROM im_store_meta; UPDATE messages SET source_id = 'legacy'; UPDATE chat_channels SET source_id = 'legacy'")
  }, false)
  await assert.rejects(store.initialize(), /ambiguous login identity/i)
  await open(db => {
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE source_id = 'legacy'").get().count, 1)
  }, false)
})

test('a conflicting encoded login and saved account fails identity migration', async t => {
  const open = await openStore(t)
  let store = await open()
  const channel = { ...scope, selfName: 'Me', channelName: 'Inbox' }
  await store.rememberChannel(channel)
  await store.ingestBatch(channel, [message('private')])
  store = await open(db => {
    db.exec('DELETE FROM im_store_meta')
    const old = JSON.stringify(['adapter', 'another'])
    for (const table of ['messages', 'chat_channels']) {
      db.prepare(`UPDATE ${table} SET source_id = ?`).run(old)
    }
  }, false)
  await assert.rejects(store.initialize(), /conflicting login identity/i)
})

test('incompatible shared-message orders roll back all source migrations', async t => {
  const open = await openStore(t)
  let store = await open()
  const old = { ...scope, selfId: 'temporary-old', selfName: 'Me', channelName: 'Old' }
  const current = { ...scope, selfName: 'Me', channelName: 'Current' }
  await store.rememberChannel(old)
  await store.rememberChannel(current)
  await store.ingestBatch(old, [message('a'), message('b', 1)])
  await store.ingestBatch(current, [message('b'), message('a', 1)])
  const first = JSON.stringify(['im-server', 'self'])
  const second = JSON.stringify(['adapter-satori', 'self'])
  store = await open(db => {
    db.exec('DELETE FROM im_store_meta')
    for (const table of ['messages', 'chat_channels']) {
      const update = db.prepare(`UPDATE ${table} SET source_id = ? WHERE source_id = ?`)
      update.run(first, JSON.stringify(['temporary-old']))
      update.run(second, JSON.stringify(['self']))
    }
    db.prepare('UPDATE chat_channels SET account_id = ? WHERE source_id = ?').run('self', first)
  }, false)
  await assert.rejects(store.initialize(), /conflicting message orders/i)
  await open(db => {
    const rows = db.prepare('SELECT source_id, COUNT(*) AS count FROM messages GROUP BY source_id ORDER BY source_id').all()
    assert.deepEqual(rows.map(row => [row.source_id, row.count]), [[second, 2], [first, 2]])
  }, false)
})

test('contiguous history forms a span while unrelated arrivals keep a gap', async (t) => {
  const open = await openStore(t)
  const store = await open()
  await store.ingestBatch(scope, [message('a'), message('b'), message('c')])
  await store.ingestBatch(scope, [message('e', 2)])
  assert.deepEqual(flags((await store.listMessages(scope)).data),
    [['a', SyncFlag.OLDEST], ['b', SyncFlag.SPAN], ['c', SyncFlag.NEWEST], ['e', SyncFlag.ISOLATED]])
})

test('overlap extends and merges spans without changing existing keys', async (t) => {
  const open = await openStore(t)
  const store = await open()
  const [existing] = await store.ingestBatch(scope, [message('b', 1), message('c', 2)])
  await store.ingestBatch(scope, [message('e', 4), message('f', 5)])
  await store.ingestBatch(scope, [message('a', 0), message('b', 1), message('c', 2), message('d', 3), message('e', 4)])
  assert.deepEqual(await spanIds(store, scope), [['a', 'b', 'c', 'd', 'e', 'f']])
  const { uid, seq } = await store.getMessage(scope, 'b')
  assert.deepEqual([uid, seq], [existing.uid, existing.seq])
})

test('same-timestamp isolated arrivals leave space for intervening history', async (t) => {
  const open = await openStore(t)
  const store = await open()
  await store.ingestBatch(scope, [message('a')])
  await store.ingestBatch(scope, [message('c')])
  await store.ingestBatch(scope, [message('d')])
  await store.ingestBatch(scope, [message('a'), message('b'), message('c'), message('d')])
  const { data: rows } = await store.listMessages(scope)
  assert.deepEqual(rows.map(row => row.id), ['a', 'b', 'c', 'd'])
})

test('deleting a message keeps its sequence and span after a database reopen', async (t) => {
  const open = await openStore(t)
  let store = await open()
  const original = await store.ingestBatch(scope, [message('a'), message('b'), message('c')])
  await store.markDead(scope, 'b')
  await store.ingestBatch(scope, [message('a'), message('b'), message('c')])

  store = await open()
  const { data } = await store.listMessages(scope, { includeDead: true })
  assert.deepEqual(data.map(({ id, seq, dead }) => [id, seq, dead]), [
    ['a', original[0].seq, false], ['b', original[1].seq, true], ['c', original[2].seq, false],
  ])
  assert.deepEqual(await spanIds(store, scope), [['a', 'b', 'c']])
})

test('a recall received before history retains its tombstone through a restart and backfill', async t => {
  const open = await openStore(t)
  let store = await open()
  const uid = await store.markDead(scope, 'b')
  store = await open()
  await store.ingestHistory(scope, [message('a'), message('b', 1), message('c', 2)])
  const { data } = await store.listMessages(scope, { includeDead: true })
  assert.deepEqual([data[1].uid, data[1].dead, data[1].syncFlag], [uid, true, SyncFlag.SPAN])
  assert.deepEqual((await store.listMessages(scope)).data.map(row => row.id), ['a', 'c'])
})

test('a page straddling an unobserved cached row cannot erase either gap', async t => {
  const open = await openStore(t)
  const store = await open()
  await store.ingestBatch(scope, [message('b', 1)])
  await store.spans(scope)
  await store.ingestHistory(scope, [message('a'), message('c', 2)])
  assert.deepEqual(await spanIds(store, scope), [['a'], ['b'], ['c']])
  await store.ingestHistory(scope, [message('a'), message('b', 1), message('c', 2)])
  assert.deepEqual(await spanIds(store, scope), [['a', 'b', 'c']])
})

test('pages backwards by an exclusive, lossless sequence cursor without counting deleted rows', async (t) => {
  const open = await openStore(t)
  const store = await open()
  await store.ingestBatch(scope, ['a', 'b', 'c', 'd', 'e'].map(id => message(id)))
  await store.markDead(scope, 'c')
  const latest = await store.listMessages(scope, { limit: 2 })
  assert.deepEqual([latest.data.map(row => row.id), latest.hasMore], [['d', 'e'], true])
  const older = await store.listMessages(scope, { before: BigInt(latest.data[0].seq), limit: 2 })
  assert.deepEqual([older.data.map(row => row.id), older.hasMore], [['a', 'b'], false])
})

test('stitching a history page keeps an edit that landed while the page was in flight', async t => {
  const open = await openStore(t)
  const store = await open()
  const [anchor] = await store.ingestBatch(scope, [{ ...message('b', 1), updatedAt: timestamp + 5 }])
  await store.ingestBatch(scope, [{ ...anchor, content: 'edited' }])
  await store.ingestHistory(scope, [message('a'), anchor], anchor.id)
  const { data } = await store.listMessages(scope)
  assert.deepEqual(data.map(({ id, content, syncFlag }) => [id, content, syncFlag]), [
    ['a', 'a', SyncFlag.OLDEST], ['b', 'edited', SyncFlag.NEWEST],
  ])
})

test('unread watermarks ignore cached history, self messages and tombstones across a reopen', async t => {
  const open = await openStore(t)
  let store = await open()
  const channel = { ...scope, selfName: 'Me', channelName: 'Inbox', kind: 'direct' }
  await store.rememberChannel(channel)
  const [cached] = await store.ingestBatch(channel, [message('cached')])
  assert.equal(await store.unreadCount(channel), 0)

  const first = await store.ingestLive(channel, message('first', 1))
  await store.ingestLive(channel, message('first', 1))
  await store.ingestLive(channel, { ...message('own', 2), user: { id: 'self' } })
  const next = await store.ingestLive(channel, message('next', 3))
  await store.ingestLive(channel, message('removed', 4))
  await store.markDead(channel, 'removed')
  assert.equal(await store.unreadCount(channel), 2)

  await store.markRead(channel, BigInt(first.message.seq))
  await store.markRead(channel, BigInt(cached.seq))
  store = await open()
  assert.equal(await store.unreadCount(channel), 1)
  assert.equal((await store.markRead(channel, BigInt(next.message.seq))).unreadCount, 0)
})

test('a failed ingest rolls back before a concurrent batch reads or allocates keys', async (t) => {
  const open = await openStore(t)
  const store = await open()
  const failed = assert.rejects(store.ingestBatch(scope, [message('duplicate'), message('duplicate')]), /unique constraint/i)
  const [, read] = await Promise.all([store.ingestBatch(scope, [message('a'), message('b')]), store.listMessages(scope), failed])
  assert.deepEqual(read.data.map(row => row.id), ['a', 'b'])
})

test('offline pagination signals an unfilled gap and keeps older history reachable', async t => {
  const store = await (await openStore(t))()
  await store.ingestHistory(scope, [message('old')])
  await store.ingestHistory(scope, [message('latest', 10)])
  const timeline = new Timeline(store, () => false)
  const page = await timeline.list(scope, undefined, {})
  assert.deepEqual(page.data.map(row => row.id), ['latest'])
  assert.match(page.error, /incomplete/)
  const older = await timeline.list(scope, undefined, { next: page.next })
  assert.deepEqual(older.data.map(row => row.id), ['old'])
})

test('concurrent requests fill different gaps in the same channel', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.after(() => release.resolve())
  const store = await (await openStore(t))()
  await store.ingestHistory(scope, [message('a')])
  const [middle] = await store.ingestBatch(scope, [message('c', 2)])
  const [latest] = await store.ingestBatch(scope, [message('e', 4)])
  const source = { features: ['message.list.from'], async getMessageList(_channel, next) {
    if (next === 'e') {
      started.resolve()
      await release.promise
      return { data: [message('d', 3)], next: 'd' }
    }
    if (next === 'c') return { data: [message('b', 1)], next: 'b' }
    throw new Error('unexpected next')
  } }
  const timeline = new Timeline(store, () => true)
  const recent = timeline.list(scope, source, { direction: 'before', next: latest.seq, limit: 1 })
  await started.promise
  const older = timeline.list(scope, source, { direction: 'before', next: middle.seq, limit: 1 })
  release.resolve()
  const pages = await Promise.all([recent, older])
  assert.deepEqual(pages.map(page => page.data.map(row => row.id)), [['d'], ['b']])
})

test('a stalled history cursor leaves cached rows retryable', async t => {
  const store = await (await openStore(t))()
  let recovered = false
  const source = { features: ['message.list.from'], async getMessageList(_channel, next) {
    if (next === undefined) return { data: [message('s', 1)], next: 's' }
    if (next === 's') return recovered
      ? { data: [message('r')], next: 'end' } : { data: [message('s', 1)], next: 's' }
    if (next === 'end') return { data: [] }
    throw new Error('unexpected next')
  } }
  const timeline = new Timeline(store, () => true)
  const partial = await timeline.list(scope, source, { limit: 2 })
  assert.deepEqual(partial.data.map(row => row.id), ['s'])
  assert.match(partial.error, /did not advance/i)
  recovered = true
  const retry = await timeline.list(scope, source, { next: partial.next })
  assert.deepEqual([retry.data.map(row => row.id), retry.error], [['r'], undefined])
})

test('history follows advancing cursors through filtered and overlapping pages', async t => {
  const store = await (await openStore(t))()
  const source = { features: ['message.list.from'], async getMessageList(_channel, next) {
    if (next === undefined) return { data: [message('b', 1), message('c', 2)], next: 'filter' }
    if (next === 'filter') return { data: [{ id: 'incomplete' }], next: 'older' }
    if (next === 'older') return { data: [message('a'), message('b', 1)], next: 'end' }
    if (next === 'end') return { data: [] }
    throw new Error('unexpected next')
  } }
  const timeline = new Timeline(store, () => true)
  const latest = await timeline.list(scope, source, { limit: 2 })
  const older = await timeline.list(scope, source, { next: latest.next })
  assert.deepEqual(older.data.map(row => row.id), ['a'])
})

test('cursorless pages cannot hide an unfilled gap between cached spans', async t => {
  const store = await (await openStore(t))()
  const channel = { ...scope, selfName: 'Me', channelName: 'Inbox' }
  await store.ingestHistory(channel, [message('a'), message('b', 1)])
  await store.ingestHistory(channel, [message('e', 4), message('f', 5)])
  const pivot = await store.getMessage(channel, 'e')
  const source = { features: ['message.list.from'], async getMessageList(_channel, next) {
    if (next === 'e') return { data: [message('d', 3)] }
    if (next === 'd') return { data: [message('b', 1), message('c', 2)] }
    throw new Error('unexpected next')
  } }
  const timeline = new Timeline(store, () => true)
  const params = { limit: 2 }
  const partial = await timeline.list(channel, source, { ...params, direction: 'before', next: pivot.seq })
  assert.deepEqual(partial.data.map(row => row.id), ['b', 'd'])
  assert.ok(partial.next)
  assert.ok(partial.error)
  const recovered = await timeline.list(channel, source, { ...params, next: partial.next })
  assert.deepEqual([recovered.data.map(row => row.id), recovered.error], [['b', 'c'], undefined])
})

test('an opaque-only adapter replays saved upstream cursors instead of using a cached message ID', async t => {
  const store = await (await openStore(t))()
  const channel = { ...scope, selfName: 'Me', channelName: 'Inbox' }
  const [anchor] = await store.ingestBatch(channel, [message('d', 3)])
  const source = { features: [], async getMessageList(_channel, next) {
    if (next === undefined) return { data: [message('f', 5), message('g', 6)], next: 'opaque-1' }
    if (next === 'opaque-1') return { data: [message('c', 2), message('d', 3), message('e', 4)], next: 'opaque-2' }
    if (next === 'opaque-2') return { data: [] }
    throw new Error('unexpected next')
  } }
  const timeline = new Timeline(store, () => true)
  const page = await timeline.list(channel, source, { direction: 'before', next: anchor.seq, limit: 2 })
  assert.deepEqual([page.data.map(row => row.id), page.next], [['c'], undefined])
})

test('invalid and foreign read sequences cannot suppress future unread messages', async t => {
  const store = await (await openStore(t))()
  const channel = { ...scope, selfName: 'Me', channelName: 'Inbox' }
  const other = { ...channel, channelId: 'other' }
  await store.rememberChannel(channel)
  await store.rememberChannel(other)
  const foreign = await store.ingestLive(other, message('foreign', 10))
  await store.ingestLive(channel, message('first', 1))
  assert.throws(() => store.markRead(channel, -1n), /out of range/)
  assert.throws(() => store.markRead(channel, MAX_SEQ + 1n), /out of range/)
  await assert.rejects(store.markRead(channel, BigInt(foreign.message.seq)), /unknown message sequence/i)
  assert.equal((await store.ingestLive(channel, message('second', 2))).unreadCount, 2)
})

test('forward replay does not mistake a cursorless latest slice for the end', async t => {
  const store = await (await openStore(t))()
  const channel = { ...scope, selfName: 'Me', channelName: 'Inbox' }
  const [pivot] = await store.ingestBatch(channel, [message('e', 4)])
  let refreshed = false
  const source = { features: [], async getMessageList() {
    if (!refreshed) return { data: [message('d', 3), message('e', 4)] }
    return { data: [message('d', 3), message('e', 4), message('f', 5)], next: 'opaque-1' }
  } }
  const timeline = new Timeline(store, () => true)
  const partial = await timeline.list(channel, source, { direction: 'after', next: pivot.seq })
  assert.ok(partial.error)
  refreshed = true
  const recovered = await timeline.list(channel, source, { direction: 'after', next: partial.next })
  assert.deepEqual([recovered.data.map(row => row.id), recovered.next], [['f'], undefined])
})

test('history arriving during a local send keeps same-timestamp replies after the send', { timeout: 3000 }, async t => {
  const store = await (await openStore(t))()
  const channel = { ...scope, selfName: 'Me', channelName: 'Inbox' }
  const gate = Promise.withResolvers()
  const waiting = Promise.withResolvers()
  t.after(() => gate.resolve())
  const source = { features: [], async getMessageList(_channel, next) {
    return next ? { data: [] } : { data: [message('reply')], next: 'end' }
  } }
  const timeline = new Timeline(store, () => true, () => {
    waiting.resolve()
    return gate.promise
  })
  const page = timeline.list(channel, source, {})
  await waiting.promise
  await store.ingestSent(channel, [{ ...message('sent'), user: { id: 'self' } }])
  gate.resolve()
  const result = await page
  assert.deepEqual(result.data.map(row => row.id), ['sent', 'reply'])
})

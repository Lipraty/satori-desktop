import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { client, entry, gateway, login, sendEvent, startFixtureServer, until, waitFor, waitForValue, watch } from './support.mjs'

async function serverWithGateway(t, accounts, handle) {
  const directory = await mkdtemp(join(tmpdir(), 'satori-gateway-'))
  const token = 'gateway-token'
  let server
  t.after(async () => {
    await server?.close()
    await rm(directory, { recursive: true, force: true })
  })
  const upstream = await gateway(t, async (request, response) => {
    let raw = ''
    for await (const chunk of request.setEncoding('utf8')) raw += chunk
    const send = (body, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    const account = request.headers['satori-user-id']
    if (!accounts.some(item => item.user.id === account) || request.headers.authorization !== `Bearer ${token}`) return send({}, 403)
    return handle(request.url.slice('/v1/'.length), JSON.parse(raw || '{}'), account, send)
  }, accounts, token)
  server = await startFixtureServer({ dataDir: directory, sp: { url: upstream.url, token } })
  return { url: server.url, app: client(server.url, t.signal), socket: await upstream.socket }
}

const timestamp = 1_750_000_000_000
const row = id => ({ id, user: { id: 'friend' }, content: id, created_at: timestamp + id.charCodeAt(0) })

test('paginated SP discovery and concurrent history keep identical channel IDs isolated by login', { timeout: 5000 }, async t => {
  const accounts = [login('first', 0), login('second', 1)]
  accounts[1].user.is_bot = true
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.after(() => release.resolve())
  const { app, socket } = await serverWithGateway(t, accounts, async (route, params, account, send) => {
    if (route === 'guild.list') return params.next
      ? send({ data: [{ id: 'unsupported' }] }) : send({ data: [{ id: 'main', name: 'Main Guild' }], next: 'more' })
    if (route === 'channel.list') {
      if (params.guild_id === 'unsupported') return send({}, 501)
      if (params.guild_id === '') {
        if (account === 'second') return send({}, 501)
        return params.next ? send({ data: [{ id: 'private-2', name: 'Dialog Two', type: 1 }] })
          : send({ data: [{ id: 'general', type: 0 }, { id: 'private-1', name: 'Dialog One', type: 1 }], next: 'direct-more' })
      }
      return params.next ? send({ data: [{ id: 'lounge' }] })
        : send({ data: [{ id: 'general', name: 'General' }], next: 'more' })
    }
    if (route === 'message.list') {
      if (params.channel_id !== 'general') return send({}, 400)
      if (account === 'first') {
        started.resolve()
        await release.promise
      }
      if (params.next === 'end') return send({ data: [] })
      return send({ data: [{ id: 'source:history/1', user: { id: 'friend', is_bot: true }, content: account, created_at: timestamp }], next: 'end' })
    }
    return send({}, 404)
  })
  const channels = await until(async () => {
    if (entry(await app.call('config.snapshot'), 'local:im')?.state !== 'active') return
    const list = await app.call('conversation.list')
    if (list.length === 6 && list.every(channel => channel.status === 'ready')) return list
  }, t.signal)
  const first = channels.find(channel => channel.self_id === 'first' && channel.name === 'General')
  const second = channels.find(channel => channel.self_id === 'second' && channel.name === 'General')
  assert.notEqual(first.conversation_id, second.conversation_id)
  assert.deepEqual([first.channel_id, second.channel_id], ['general', 'general'])
  assert.deepEqual(channels.filter(channel => channel.name === 'Main Guild').map(channel => channel.self_id).sort(), ['first', 'second'])
  assert.deepEqual(channels.filter(channel => channel.kind === 'direct').map(({ self_id, name }) => [self_id, name]).sort(), [
    ['first', 'Dialog One'], ['first', 'Dialog Two'],
  ])

  const page = conversation_id => app.call('message.list', { conversation_id })
  const pending = Promise.all([page(first.conversation_id), page(first.conversation_id)])
  await started.promise
  const other = await page(second.conversation_id)
  assert.deepEqual(other.data.map(({ id, channel_id, content, user }) => [id, channel_id, content, user.is_bot]),
    [['source:history/1', 'general', 'second', true]])
  release.resolve()
  const results = await pending
  assert.deepEqual(results.map(result => result.data.map(({ id, content }) => [id, content])), [
    [['source:history/1', 'first']], [['source:history/1', 'first']],
  ])

  const events = await app.events()
  sendEvent(socket, accounts[1], 'message-created', { id: 'general' }, { id: 'source:live/2', content: 'Hello', created_at: timestamp + 1 })
  const live = await waitFor(events, 'message-created')
  assert.deepEqual([live.conversation_id, live.message.channel_id, live.message.id], [second.conversation_id, 'general', 'source:live/2'])
  await app.call('message.read', { conversation_id: second.conversation_id, seq: live.message.seq })
  const read = await waitFor(events, 'message-read')
  assert.deepEqual([read.seq, read.user?.id, read.user?.is_bot], [live.message.seq, 'second', true])
  sendEvent(socket, accounts[1], 'message-updated', { id: 'general' }, { id: 'source:live/2', content: 'Edited', updated_at: timestamp + 2 })
  const edited = await waitFor(events, 'message-updated')
  assert.deepEqual([edited.message.uid, edited.message.updated_at], [live.message.uid, timestamp + 2])
  assert.equal((await app.call('conversation.list')).find(item => item.conversation_id === second.conversation_id).last_message.content, 'Edited')
  sendEvent(socket, accounts[1], 'message-deleted', { id: 'general' }, { id: 'source:live/2' })
  assert.equal((await waitFor(events, 'message-deleted')).uid, live.message.uid)
  assert.deepEqual((await page(second.conversation_id)).data.map(message => message.id), ['source:history/1'])
  assert.equal((await app.call('conversation.list')).find(item => item.conversation_id === second.conversation_id).last_message.content, 'second')
  assert.deepEqual((await page(first.conversation_id)).data.map(message => message.content), ['first'])
})

test('SP contacts and direct channels follow refreshed login identity and pagination', { timeout: 5000 }, async t => {
  const accounts = [login('first', 0), login('second', 1)]
  accounts[0].features.push('friend.list')
  const { app, socket, url } = await serverWithGateway(t, accounts, (route, params, account, send) => {
    if (route === 'guild.list' || route === 'channel.list') return send({ data: [] })
    if (route === 'friend.list') {
      if (params.next === 'friends-more') return send({ data: [{ user: { id: 'alice' } }, { user: { id: `bob-${account}` } }] })
      if (params.next !== undefined) return send({}, 400)
      return send({ data: [{ user: { id: 'alice' } }, { user: { id: account } }], next: 'friends-more' })
    }
    if (route === 'user.channel.create') return send({ id: `direct-${params.user_id}`, type: 1, ...(params.guild_id && { parent_id: params.guild_id }) })
    return send({}, 501)
  })
  const reader = watch(t, url, 'login.list')
  const initial = await waitForValue(reader, logins =>
    logins.some(item => item.user?.id === 'first') && logins.some(item => item.user?.id === 'second'))
  accounts[1].features.push('friend.list')
  sendEvent(socket, accounts[1], 'login-updated')
  const updated = await waitForValue(reader, logins =>
    logins.some(item => item.user?.id === 'second' && item.features.includes('friend.list')))
  await reader.return()
  const first = initial.find(item => item.user?.id === 'first')
  const second = updated.find(item => item.user?.id === 'second')
  const friends = (login, body) => app.call('friend.list', { login: { sn: login.sn }, body })
  const firstPage = await friends(first, {})
  assert.deepEqual(firstPage.data.map(({ user }) => user.id), ['alice', 'first'])
  assert.deepEqual((await friends(first, { next: firstPage.next })).data.map(({ user }) => user.id), ['alice', 'bob-first'])
  assert.deepEqual((await friends(second, {})).data.map(({ user }) => user.id), ['alice', 'second'])
  assert.equal((await app.raw('friend.list', { login: { sn: -1 }, body: {} }))[1].error, 'Unknown login.')
  const native = (account, body) => app.request('/v1/friend.list', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Satori-Platform': 'test', 'Satori-User-Id': account },
    body: JSON.stringify(body),
  })
  assert.deepEqual((await (await native('second', { next: 'friends-more' })).json()).data.map(({ user }) => user.id), ['alice', 'bob-second'])
  assert.equal((await native('missing', {})).status, 403)
  assert.equal((await app.request('/v1/friend.list')).status, 405)

  const open = (login, guild_id) => app.call('user.channel.create', {
    login: { sn: login.sn }, body: { user_id: 'alice', ...(guild_id && { guild_id }) },
  })
  const [opened, repeated] = await Promise.all([open(first, 'guild'), open(first, 'guild')])
  const other = await open(second)
  assert.equal(opened.body.parent_id, 'guild')
  assert.equal(repeated.conversation_id, opened.conversation_id)
  assert.notEqual(other.conversation_id, opened.conversation_id)
  const conversations = await app.call('conversation.list')
  assert.deepEqual(conversations.map(({ conversation_id, self_id }) => [conversation_id, self_id]).sort(), [
    [opened.conversation_id, 'first'], [other.conversation_id, 'second'],
  ].sort())
})

async function historyFixture(t, getHistory) {
  const account = login('history-bot', 0)
  account.features.push('message.list.from')
  const channel = { id: 'history/inbox', name: 'Inbox', type: 1 }
  const { app, socket } = await serverWithGateway(t, [account], (route, params, _account, send) => {
    if (route === 'guild.list') return send({}, 500)
    if (route === 'channel.list') return send({ data: [channel] })
    if (route === 'message.list' && params.channel_id === channel.id) return getHistory(params, send)
    return send({}, 501)
  })
  const conversation = await until(async () => {
    if (entry(await app.call('config.snapshot'), 'local:im')?.state !== 'active') return
    return (await app.call('conversation.list')).find(item => item.name === channel.name && item.status === 'ready')
  }, t.signal)
  return { app, socket, account, channel, conversation_id: conversation.conversation_id }
}

test('SP history retries a failed gap without duplicating a cached original ID', { timeout: 5000 }, async t => {
  let failed = false
  const { app, socket, account, channel, conversation_id } = await historyFixture(t, (params, send) => {
    if (params.next === undefined) return send({ data: ['d/raw', 'e/raw'].map(row), next: 'd/raw' })
    if (params.next === 'd/raw') return send({ data: [row('c/raw')], next: 'older-c' })
    if (params.next === 'older-c') {
      if (!failed) { failed = true; return send({}, 500) }
      return send({ data: ['a/raw', 'b/raw'].map(row) })
    }
    if (params.next === 'a/raw') return send({ data: [] })
    return send({}, 400)
  })
  const events = await app.events()
  sendEvent(socket, account, 'message-created', channel, row('b/raw'))
  const cached = (await waitFor(events, 'message-created')).message
  const latest = await app.call('message.list', { conversation_id, limit: 2 })
  const middle = await app.call('message.list', { conversation_id, before: latest.data[0].seq, limit: 1 })
  const partial = await app.call('message.list', { conversation_id, before: middle.data[0].seq, limit: 2 })
  assert.deepEqual(partial.data.map(message => message.id), ['b/raw'])
  assert.match(partial.error, /try again/i)
  assert.equal(partial.has_more, true)
  const recovered = await app.call('message.list', { conversation_id, next: partial.next, limit: 2 })
  assert.deepEqual(recovered.data.map(message => message.id), ['a/raw', 'b/raw'])
  assert.equal(recovered.data[1].seq, cached.seq)
  assert.equal(recovered.error, undefined)
  const end = await app.call('message.list', { conversation_id, next: recovered.next })
  assert.deepEqual([end.data, end.has_more], [[], false])
})

test('SP forward and around pages continue from the original message ID', { timeout: 5000 }, async t => {
  const { app, socket, account, channel, conversation_id } = await historyFixture(t, (params, send) => {
    if (params.direction === 'after' && params.next === 'b/raw') return send({ data: ['c/raw', 'd/raw'].map(row), next: 'past-c', prev: 'future-d' })
    if (params.direction === 'after' && params.next === 'future-d') return send({ data: [row('e/raw')], prev: 'forward-end' })
    if (params.next === 'forward-end') return send({ data: [] })
    if (params.direction === 'before' && params.next === 'b/raw') return send({ data: [row('a/raw')], next: 'forward-start' })
    if (params.next === 'forward-start') return send({ data: [] })
    return send({}, 400)
  })
  const events = await app.events()
  sendEvent(socket, account, 'message-created', channel, row('b/raw'))
  const pivot = (await waitFor(events, 'message-created')).message
  const newer = await app.call('message.list', { conversation_id, after: pivot.seq, order: 'desc', limit: 2 })
  assert.deepEqual(newer.data.map(message => message.id), ['d/raw', 'c/raw'])
  const latest = await app.call('message.list', { conversation_id, direction: 'after', next: newer.next })
  assert.deepEqual(latest.data.map(message => message.id), ['e/raw'])
  assert.equal(latest.next, null)
  const around = await app.call('message.list', { conversation_id, around: pivot.seq, limit: 3 })
  assert.deepEqual(around.data.map(message => message.id), ['a/raw', 'b/raw', 'c/raw'])
  assert.deepEqual([around.prev, around.next], [around.data[0].seq, around.data[2].seq])
})

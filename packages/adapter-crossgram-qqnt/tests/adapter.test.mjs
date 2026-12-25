import Http from '@cordisjs/http'
import Server from '@cordisjs/server'
import Satori, { Context, select, Universal } from '@satorijs/core'
import QQNTBot, { QQNT } from '@satoriapp/adapter-crossgram-qqnt'
import { deepEqual, equal, ok, rejects } from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { test } from 'node:test'

const group = { id: '123', kind: 'group', title: 'Group' }
const records = [1, 2, 3, 5, 4, 6].map((timestamp, i) => ({
  id: `m${i + 1}`, msgSeq: String(9007199254740992n + BigInt(i)), timestamp, conversationId: group.id,
  senderId: 'friend', sender: { id: 'friend', name: 'Friend', alias: 'Member' }, outgoing: false,
  parts: [{ type: 'text', text: 'a@foo&b', entities: [{ type: 'mention', offset: 1, length: 4, userId: 'foo' }] }],
}))

async function fixture(t) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.use(Http)
  const server = await ctx.use(Server, { host: '127.0.0.1', port: 0 })
  await ctx.use(Satori)
  const events = new EventEmitter()
  const sockets = []
  const wait = name => once(events, name, { signal: AbortSignal.timeout(3000) })
  ctx.on('login-updated', session => {
    if (session.bot.status === Universal.Status.ONLINE) events.emit('online')
  })
  server.get('/v1/status', async () => Response.json({ ready: true, selfUid: 'self' }))
  server.get('/v1/users/self', async () => Response.json({ id: 'self', name: 'Me' }))
  server.ws('/v1/events/ws', async (req, accept) => {
    const socket = await accept()
    sockets.push({ socket, id: req.query.get('lastEventId'), auth: req.headers.get('authorization') })
  })
  const online = wait('online')
  const bot = await ctx.use(QQNTBot, { endpoint: server.publicUrl, token: 'fixture', retryInterval: 5 })
  await online
  equal(bot.sid, 'qqnt:self')
  equal(sockets[0].auth, 'Bearer fixture')
  return { ctx, server, bot, sockets, events, wait }
}

test('native routes bind path arguments and pass query and body objects without reshaping', async t => {
  const { bot, server } = await fixture(t)
  const requests = []
  server.all('/v1/*path', async req => {
    const url = new URL(req.url, server.publicUrl)
    const data = req.method === 'POST' ? await req.json() : undefined
    requests.push([req.method, url.pathname, Object.fromEntries(req.query), data, req.headers.get('authorization')])
    if (url.pathname === '/v1/reactions/asset') return new Response('image')
    return Response.json({ ok: true })
  })
  const { internal } = bot
  const member = { role: 'administrator' }
  const poke = { userId: 'friend', count: 2 }
  const target = { conversationId: '123', messageId: 'm1' }
  const selection = { ...target, reactionKeys: ['1:2'] }
  await internal.getMembers('a/b', { cursor: 'x+y', limit: 30 })
  await internal.setMemberRole('123', 'user?#', member)
  await internal.sendPoke('123', poke)
  await internal.getMessageReactions(target)
  await internal.setMessageReactions(selection)
  const asset = await internal.getReactionAsset({ reactionKey: '1:2' })
  equal(await asset.text(), 'image')
  deepEqual(requests, [
    ['GET', '/v1/conversations/a%2Fb/members', { cursor: 'x+y', limit: '30' }, undefined, 'Bearer fixture'],
    ['POST', '/v1/conversations/123/members/user%3F%23/role', {}, member, 'Bearer fixture'],
    ['POST', '/v1/conversations/123/pokes', {}, poke, 'Bearer fixture'],
    ['GET', '/v1/messages/reactions', target, undefined, 'Bearer fixture'],
    ['POST', '/v1/messages/reactions', {}, selection, 'Bearer fixture'],
    ['POST', '/v1/reactions/asset', {}, { reactionKey: '1:2' }, 'Bearer fixture'],
  ])
})

test('member lookup follows the native cursor and exposes the same roles through SP', async t => {
  const { bot, server } = await fixture(t)
  const cursors = []
  server.get('/v1/conversations/123', async () => Response.json(group))
  server.get('/v1/conversations/123/members', async ({ query }) => {
    const cursor = query.get('cursor')
    cursors.push(cursor)
    if (!cursor) return Response.json({ members: [], nextCursor: 'scene+2' })
    return Response.json({ members: [{ user: { id: 'user', name: 'Name', alias: 'Nick' }, role: 'administrator' }] })
  })
  ok(bot.internal instanceof QQNT.Internal)
  const member = await bot.getGuildMember('123', 'user')
  equal(member.nick, 'Nick')
  deepEqual(member.roles, [{ id: 'administrator' }])
  deepEqual(cursors, [null, 'scene+2'])
  deepEqual((await bot.getGuildMemberRoleList('123', 'user')).data, member.roles)
  deepEqual((await bot.getGuildRoleList('123')).data.map(role => role.id), ['owner', 'administrator', 'member'])
  await rejects(bot.getGuildMember('123', 'absent'), /not found/)
  deepEqual(bot.features, Object.entries(Universal.Methods).filter(([, method]) => bot[method.name]).map(([name]) => name))
  equal(await bot.supports('reaction.clear'), false)
})

test('native updates retain their identity without manufacturing SP actions or repeating requests', async t => {
  const { ctx, bot, sockets, wait, events } = await fixture(t)
  const native = [], standard = []
  const request = { kind: 'group-join', status: 'pending', id: 'r', requester: { id: 'friend' }, group }
  ctx.on('internal/session', session => {
    if (session.type === 'internal') native.push(session.event._type)
    else standard.push(session.type)
  })
  ctx.on('qqnt/read', (payload, source) => events.emit('read', payload, source.sid))
  const done = wait('read')
  const inputs = [
    { type: 'request', request },
    { type: 'request', request: { ...request, requester: { id: 'friend', level: 10 } } },
    { type: 'request', request: { ...request, status: 'accepted' } },
    { type: 'call-signal', callId: 'call', signal: 'incoming' },
    { type: 'voice-transcript', messageId: 'm1', transcript: 'Hello' },
    { type: 'message-reactions', context: { reactions: [{ key: '1:2', count: 3 }], maxSelected: 20 } },
    { type: 'message-edit', message: records[0] },
    { type: 'message-delete', messageIds: ['m2', 'm3'] },
    { type: 'read', upToMessageId: 'm3', unreadCount: 0 },
  ]
  for (const event of inputs) sockets[0].socket.send(JSON.stringify({ event: event.request ? event : { conversation: group, timestamp: 123, ...event } }))
  const [payload, sid] = await done
  equal(sid, bot.sid)
  equal(payload.upToMessageId, 'm3')
  deepEqual(native, inputs.map(event => `qqnt/${event.type}`))
  deepEqual(standard, ['guild-member-request', 'message-updated', 'message-deleted', 'message-deleted'])
})

test('session provides local native methods but neither raw local metadata nor credentials cross SP', async t => {
  const { ctx, bot, sockets, events, wait } = await fixture(t)
  const frames = []
  ctx.on('internal/session', session => frames.push(JSON.stringify(session.toJSON())))
  ctx.on('message-created', session => events.emit('created', session))
  const received = wait('created')
  const locator = { kind: 'voice', sourcePath: 'private-path' }
  const message = {
    ...records[0],
    reactionContext: { reactions: [{ key: '1:2', count: 3 }], maxSelected: 20 },
    parts: [
      { type: 'media', media: { kind: 'file', voice: true, transcript: 'hello', locator } },
      { type: 'sticker', sticker: { reference: { kind: 'market', key: 'private-key' } } },
      { type: 'card', card: { kind: 'location', title: 'Map', location: { lat: 10, lng: 20 }, raw: { value: 'private-json' } } },
      { type: 'inline-keyboard', keyboard: { botAppid: 'bot', rows: [{ buttons: [{
        id: 'b', label: 'click', data: 'abc', type: 1, visitedLabel: 'clicked', style: 2, clickLimit: 1,
        permissionType: 1, specifyRoleIds: ['123', '456'], specifyTinyids: [], atBotShowChannelList: false, unsupportTips: 'update',
      }] }] } },
    ],
  }
  sockets[0].socket.send(JSON.stringify({ event: {
    type: 'message', conversation: { ...group, lastMessage: { id: 'private-other' } }, message,
  } }))
  const [session] = await received
  equal(session.qqnt.message.reactionContext.reactions[0].count, 3)
  equal((await session.qqnt.getUser('self')).id, bot.selfId)
  equal(session.elements[0].attrs.transcript, 'hello')
  equal(session.elements[2].type, 'qqnt:location')
  equal(session.elements[2].attrs.lat, 10)
  const [button] = select(session.content, 'button-group > button')
  equal(button.attrs.data, 'abc')
  equal(button.attrs.visitedLabel, 'clicked')
  equal(button.attrs.style, '2')
  equal(button.attrs.clickLimit, '1')
  equal(button.attrs.permissionType, '1')
  equal(button.attrs.specifyRoleIds, '123,456')
  equal(button.attrs.atBotShowChannelList, false)
  equal(button.toString(true), 'click')
  equal(frames.length, 2)
  ok(frames.every(frame => !frame.includes('private-')))
  const result = await ctx.satori.handleInternalRoute(new Request(bot.getInternalUrl('/_api/getStatus'), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '[]',
  }))
  equal(result.status, 403)
})

test('native elements expose standard descendants in history and serialized content', async t => {
  const { bot, server } = await fixture(t)
  const markdown = '**Hello** <img src="not-an-image"/>'
  const kinds = ['mini-app', 'link', 'music', 'contact', 'location', 'application']
  const parts = [
    { type: 'markdown', content: markdown },
    { type: 'text', text: '[笑]', entities: [{ type: 'qq-face', faceId: '14', faceType: 1, offset: 0, length: 3 }] },
    ...kinds.map(kind => ({ type: 'card', card: {
      kind, title: 'A & B', description: 'Detail', url: `https://example.test/${kind}`,
      thumbnailUrl: `https://example.test/${kind}.png`, raw: { payload: 'private-raw' },
    } })),
    { type: 'card', card: { kind: 'application', title: 'Invite', groupInvite: { groupCode: '123', msgSeq: '987' } } },
  ]
  server.get('/v1/conversations/123/history', async () => Response.json({ messages: [{ ...records[0], parts }] }))
  const { data: [message] } = await bot.getMessageList('123')
  ok(!message.content.includes('private-raw'))
  for (const source of [message.elements, message.content]) {
    equal(select(source, 'qqnt:markdown')[0].toString(true), markdown)
    equal(select(source, 'qqnt:face')[0].toString(true), '[笑]')
    deepEqual(select(source, 'img').map(img => img.attrs.src), kinds.map(kind => `https://example.test/${kind}.png`))
    for (const kind of kinds) {
      const [card] = select(source, `qqnt:${kind}`)
      equal(card.attrs.title, 'A & B')
      equal(select(card.children, 'a')[0].attrs.href, `https://example.test/${kind}`)
      deepEqual(card.children.map(child => child.type), ['img', 'a', 'br', 'text'])
      equal(card.children[1].toString(true), 'A & B')
      equal(card.children[3].toString(true), 'Detail')
    }
    const [invite] = select(source, 'qqnt:group-invite')
    equal(invite.attrs.groupCode, '123')
    equal(invite.attrs.msgSeq, '987')
    equal(invite.toString(true), 'Invite')
  }
})

test('service actions retain their native distinction without inferring pokes from text', async t => {
  const { bot, server } = await fixture(t)
  const actions = [
    { type: 'custom', text: 'Alice戳了戳你' },
    { type: 'phone-call' },
    { type: 'members-joined', text: 'Bob joined', members: [{ id: 'bob' }], actor: { id: 'alice' } },
  ]
  server.post('/v1/messages/get', async req => {
    const { messageId } = await req.json()
    return Response.json({ ...records[0], parts: [], serviceAction: actions[messageId] })
  })
  for (const [index, action] of actions.entries()) {
    const { content } = await bot.getMessage('123', String(index))
    const [notice] = select(content, 'qqnt:service')
    equal(notice.attrs.type, action.type)
    equal(notice.toString(true), action.text ?? '[QQ call]')
  }
})

test('history follows bridge traversal, independent of displayed time and order', async t => {
  const { bot, server } = await fixture(t)
  const requests = []
  server.get('/v1/conversations/123/history', async ({ query }) => {
    requests.push(Object.fromEntries(query))
    const limit = Number(query.get('limit'))
    const after = query.get('afterId')
    const before = query.get('beforeId')
    const index = records.findIndex(item => item.id === (after || before))
    if (before === 'bad') return new Response(null, { status: 429 })
    const messages = after ? records.slice(index + 1) : records.slice(0, before ? index : records.length).reverse()
    return Response.json({ messages: messages.slice(0, limit) })
  })
  server.post('/v1/messages/get', async req => Response.json(records[Number((await req.json()).messageId.slice(1)) - 1]))
  const page = await bot.getMessageList('123', undefined, 'before', 3)
  deepEqual(page.data.map(item => item.id), ['m5', 'm4', 'm6'])
  const older = await bot.getMessageList('123', page.next, 'before', 3, 'desc')
  equal(requests[0].latest, '1')
  equal(requests[1].beforeId, 'm4')
  deepEqual(older.data.map(item => item.id), ['m3', 'm2', 'm1'])
  const around = await bot.getMessageList('123', 'm2', 'around', 3)
  deepEqual(around.data.map(item => item.id), ['m1', 'm2', 'm3'])
  equal(requests.at(-1).afterId, 'm2')
  await rejects(bot.getMessageList('123', 'bad'), error => error.response.status === 429)
})

test('send is a receipt; only a bridge message is a creation, including self echoes', async t => {
  const { ctx, bot, server, events, wait, sockets } = await fixture(t)
  const message = { ...records[0], outgoing: true, senderId: 'self', sender: { id: 'self', name: 'Me' }, replyToId: 'm0' }
  const sent = [], created = [], requests = []
  ctx.on('send', session => { sent.push(session.messageId) })
  ctx.on('message-created', session => { created.push(session.toJSON()); events.emit('created') })
  server.post('/v1/messages', async req => {
    const manifest = JSON.parse(Buffer.from(req.headers.get('x-qqnt-manifest'), 'base64url'))
    requests.push({ manifest, bytes: Buffer.from(await req.arrayBuffer()), auth: req.headers.get('authorization') })
    return Response.json(message)
  })
  const [src] = await bot.createUpload(new Blob(['a']))
  const result = await bot.createMessage('123', `<quote id="m0"/>hi<img src="${src}"/><at id="foo"/><img src="data:,b"/>`)
  deepEqual(sent, ['m1'])
  deepEqual(created, [])
  equal(result[0].user.id, 'self')
  const [{ manifest, bytes, auth }] = requests
  equal(auth, 'Bearer fixture')
  equal(manifest.replyToId, 'm0')
  deepEqual(manifest.parts.map(item => item.type), ['text', 'media', 'text', 'media'])
  equal(manifest.mediaFraming, 'length-prefixed-v1')
  equal(bytes.toString('hex'), '000000016100000000000000016200000000')
  const received = wait('created')
  sockets[0].socket.send(JSON.stringify({ id: 'e1', event: { type: 'message', message, conversation: group } }))
  await received
  equal(created.length, 1)
  equal(created[0].guild.id, group.id)
  equal(created[0].user.id, 'self')
  equal(created[0].message.quote?.id, 'm0')
  equal(created[0].message.content, '<quote id="m0"/>a<at id="foo" name="foo"/>&amp;b')
  const online = wait('online')
  sockets[0].socket.close()
  await online
  equal(sockets[1].id, 'e1')
  await bot.stop()
  ok(!bot.isActive)
})

test('outgoing elements preserve paragraph, link, channel and image content', async t => {
  const { bot, server } = await fixture(t)
  const requests = []
  server.post('/v1/messages', async req => {
    requests.push({
      manifest: JSON.parse(Buffer.from(req.headers.get('x-qqnt-manifest'), 'base64url')),
      bytes: Buffer.from(await req.arrayBuffer()),
    })
    return Response.json({ ...records[0], outgoing: true, senderId: 'self' })
  })

  await bot.createMessage('123', 'start<p>one<br/>two</p>'
    + '<p><a href="https://example.test/?a=1&amp;b=2"><b>https://example.test/?a=1&amp;b=2</b></a>'
    + ' <a href="https://docs.test">docs</a> <a href="https://empty.test"/>'
    + ' <sharp id="123" name="Group"/></p>'
    + '<image src="data:,a"/><image url="data:,b"/><img src="data:,c"/><img url="data:,d"/>')

  equal(requests.length, 1)
  const { manifest, bytes } = requests[0]
  deepEqual(manifest.parts.map(part => part.type), ['text', 'media', 'media', 'media', 'media'])
  equal(manifest.parts[0].text, 'start\none\ntwo\nhttps://example.test/?a=1&b=2 docs https://docs.test https://empty.test #Group\n')
  deepEqual(manifest.parts.slice(1).map(part => part.media.kind), ['image', 'image', 'image', 'image'])
  equal(manifest.mediaFraming, 'length-prefixed-v1')
  equal(bytes.toString('hex'), '000000016100000000000000016200000000000000016300000000000000016400000000')
})

test('native faces and explicit pokes consume their fallback once; notices never repeat the action', async t => {
  const { bot, server } = await fixture(t)
  const requests = []
  server.post('/v1/messages', async req => {
    requests.push(JSON.parse(Buffer.from(req.headers.get('x-qqnt-manifest'), 'base64url')))
    return Response.json(records[0])
  })
  server.post('/v1/conversations/123/pokes', async req => {
    const poke = await req.json()
    requests.push(poke)
    if (!poke.count) return Response.json({ count: 1 })
    return Response.json({ count: poke.count, message: {
      ...records[1], parts: [], serviceAction: { type: 'custom', text: 'Alice戳了戳你' },
    } })
  })
  const result = await bot.createMessage('123', '<qqnt:face id="14">[微笑]</qqnt:face>'
    + '<qqnt:poke id="user" count="2">poke</qqnt:poke><qqnt:markdown>**Hello**</qqnt:markdown>')
  deepEqual(result.map(message => message.id), ['m1', 'm2', 'm1'])
  await bot.createMessage('123', result[1].content)
  equal(requests.length, 4)
  deepEqual(requests[0].parts, [{
    type: 'text', text: '[微笑]', entities: [{ type: 'qq-face', faceId: '14', faceType: 1, offset: 0, length: 4 }],
  }])
  deepEqual(requests[1], { userId: 'user', count: 2 })
  equal(requests[2].parts[0].text, '**Hello**')
  equal(requests[3].parts[0].text, 'Alice戳了戳你')
  await rejects(bot.createMessage('123', '<quote id="m0"/><qqnt:poke id="user"/>'), /cannot be sent as replies/)
  await rejects(bot.createMessage('123', '<qqnt:poke id="user" count="invalid"/>'), /count/)
  deepEqual(await bot.createMessage('123', '<qqnt:poke id="user"/>'), [])
  deepEqual(requests.slice(4), [{ userId: 'user' }])
})

test('quotes separate messages without replacing the previous reply', async t => {
  const { bot, server } = await fixture(t)
  const requests = []
  server.post('/v1/messages', async req => {
    requests.push(JSON.parse(Buffer.from(req.headers.get('x-qqnt-manifest'), 'base64url')))
    return Response.json({ ...records[0], id: `sent-${requests.length}`, outgoing: true, senderId: 'self' })
  })

  const result = await bot.createMessage('123', 'before<quote id="m0"/>first<quote id="m2"/>second')
  deepEqual(result.map(message => message.id), ['sent-1', 'sent-2', 'sent-3'])
  deepEqual(requests.map(manifest => [manifest.replyToId, manifest.parts[0].text]), [
    [undefined, 'before'], ['m0', 'first'], ['m2', 'second'],
  ])
  await rejects(bot.createMessage('123', '<quote id="m0"/><quote id="m2"/>lost'), /multiple replies/)
  await rejects(bot.createMessage('123', '<quote id="m0"/>'), /require message content/)
  equal(requests.length, 3)
})

test('message boundaries and forwards use existing IDs and emit receipts', async t => {
  const { bot, server, ctx } = await fixture(t)
  const requests = [], sent = []
  ctx.on('send', session => {
    sent.push([session.messageId, session.event._data.message.id, session.qqnt.message.id])
  })
  let count = 0
  const receipt = () => ({
    ...records[0], id: `sent-${++count}`, outgoing: true, senderId: 'self', sender: { id: 'self', name: 'Me' },
  })
  server.post('/v1/messages', async req => {
    const manifest = JSON.parse(Buffer.from(req.headers.get('x-qqnt-manifest'), 'base64url'))
    requests.push({ text: manifest.parts[0].text })
    return Response.json(receipt())
  })
  server.post('/v1/messages/forward', async req => {
    requests.push(await req.json())
    return Response.json({ messages: [receipt()] })
  })
  server.post('/v1/messages/get', async () => Response.json({
    ...records[0],
    id: 'outer',
    conversationId: 'source',
    parts: [{
      type: 'multi-forward', title: 'History', preview: 'Alice: Hello',
      locator: { conversationId: 'source', rootMessageId: 'outer' },
    }],
  }))
  const original = await bot.getMessage('source', 'outer')
  const [forward] = select(original.content, 'message')
  equal(forward.attrs.forward, true)
  equal(forward.attrs.id, 'outer')
  equal(forward.attrs.channelId, 'source')
  equal(forward.toString(true), 'History\nAlice: Hello')
  const result = await bot.createMessage('123', 'alpha<message>beta</message>gamma'
    + '<message id="first" channel-id="source"/>delta'
    + '<message forward channel-id="source"><message id="m1"/><message id="m2"/></message>epsilon'
    + original.content + 'zeta<message forward id="outer" channel-id="source"/>')

  deepEqual(requests, [
    { text: 'alpha' },
    { text: 'beta' },
    { text: 'gamma' },
    { from: 'source', to: '123', messageIds: ['first'], merged: false },
    { text: 'delta' },
    { from: 'source', to: '123', messageIds: ['m1', 'm2'], merged: true },
    { text: 'epsilon' },
    { from: 'source', to: '123', messageIds: ['outer'], merged: false },
    { text: 'zeta' },
    { from: 'source', to: '123', messageIds: ['outer'], merged: false },
  ])
  deepEqual(result.map(message => message.id), Array.from({ length: 10 }, (_, i) => `sent-${i + 1}`))
  deepEqual(sent, result.map(message => [message.id, message.id, message.id]))
})

test('unsupported merged forwards are rejected before any send', async t => {
  const { bot, server } = await fixture(t)
  const requests = []
  server.post('/v1/messages', async req => {
    requests.push(await req.arrayBuffer())
    return Response.json(records[0])
  })
  server.post('/v1/messages/forward', async req => {
    requests.push(await req.json())
    return Response.json({ messages: [] })
  })

  await rejects(bot.createMessage('123', 'prefix<message forward><message>invented</message></message>'), /existing conversation message IDs/)
  await rejects(bot.createMessage('123', '<message forward><message id="m1"/>extra</message>'), /existing conversation message IDs/)
  await rejects(bot.createMessage('123', '<message forward><message id="m1" channel-id="a"/><message id="m2" channel-id="b"/></message>'), /same conversation/)
  await rejects(bot.createMessage('123', '<qqnt:forward id="root" channel-id="source" parent-message-id="nested"/>'), /nested forwards/)
  await rejects(bot.createMessage('123', '<message forward id="root" channel-id="source" parent-message-id="nested"/>'), /nested forwards/)
  await rejects(bot.createMessage('123', '<quote id="m0"/><message id="m1"/>'), /cannot be sent as replies/)
  equal(requests.length, 0)
})

test('received stickers resend natively with replies rather than as image uploads', async t => {
  const { bot, server } = await fixture(t)
  const reference = { kind: 'sysface', faceId: '123', faceType: 1, name: 'Face', animated: true }
  const requests = []
  server.post('/v1/messages/get', async () => Response.json({
    ...records[0],
    parts: [{ type: 'sticker', sticker: { title: 'Face', reference } }],
  }))
  server.post('/v1/messages', async req => {
    requests.push({
      manifest: JSON.parse(Buffer.from(req.headers.get('x-qqnt-manifest'), 'base64url')),
      bytes: Buffer.from(await req.arrayBuffer()),
    })
    return Response.json({ ...records[0], outgoing: true, senderId: 'self' })
  })

  const message = await bot.getMessage('123', 'm1')
  const [img] = select(message.elements, 'qqnt:sysface > img')
  const { src } = img.attrs
  ok(src.startsWith('internal:qqnt/self/asset/stickers/'))
  await bot.createMessage('123', `<quote id="m0"/>${message.content}`)
  deepEqual(requests[0].manifest.sticker, reference)
  equal(requests[0].manifest.replyToId, 'm0')
  equal(requests[0].manifest.parts, undefined)
  equal(requests[0].manifest.media, undefined)
  equal(requests[0].bytes.length, 0)

  await bot.createMessage('123', `before<img src="${src}"/>after`)
  deepEqual(requests.slice(1).map(({ manifest }) => manifest.sticker ? 'sticker' : manifest.parts[0].text), [
    'before', 'sticker', 'after',
  ])
  await rejects(bot.createMessage('123', `<img src="${src.replace('/self/', '/other/')}"/>`), /sticker reference/)
  equal(requests.length, 4)
})

test('market and favorite stickers stay selectable and resend their own native references exactly once', async t => {
  const { bot, server } = await fixture(t)
  const references = [
    { kind: 'market', packageId: '7', stickerId: '8', name: 'Market', key: 'private-key', staticPath: 'private-image' },
    { kind: 'favorite', resId: '9', name: 'Favorite', path: 'private-file', locator: { filePath: 'private-path' } },
  ]
  server.post('/v1/messages/get', async () => Response.json({
    ...records[0], parts: references.map(reference => ({
      type: 'sticker', sticker: { reference, title: reference.name, width: 100, height: 120 },
    })),
  }))
  const sent = []
  server.post('/v1/messages', async req => {
    sent.push(JSON.parse(Buffer.from(req.headers.get('x-qqnt-manifest'), 'base64url')))
    return Response.json(records[0])
  })
  const message = await bot.getMessage('123', 'm1')
  ok(!message.content.includes('private-'))
  for (const source of [message.elements, message.content]) {
    const [market] = select(source, 'qqnt:marketface')
    equal(market.attrs.id, '8')
    equal(market.attrs.packageId, '7')
    equal(select(source, 'qqnt:favorite')[0].attrs.id, '9')
    deepEqual(select(source, 'img').map(img => img.attrs.title), ['Market', 'Favorite'])
    ok(select(source, 'img').every(img => img.attrs.src.startsWith('internal:qqnt/self/asset/stickers/')))
  }
  await bot.createMessage('123', message.content)
  deepEqual(sent.map(item => item.sticker), references)
})

test('voice and group file restrictions retain message boundaries', async t => {
  const { bot, server } = await fixture(t)
  const requests = []
  server.post('/v1/messages', async req => {
    requests.push({
      manifest: JSON.parse(Buffer.from(req.headers.get('x-qqnt-manifest'), 'base64url')),
      bytes: Buffer.from(await req.arrayBuffer()),
    })
    return Response.json({ ...records[0], outgoing: true, senderId: 'self' })
  })

  await bot.createMessage('123', 'before<audio url="data:,voice"/>after')
  equal(requests.length, 3)
  equal(requests[0].manifest.parts[0].text, 'before')
  equal(requests[1].manifest.media[0].kind, 'voice')
  equal(requests[1].bytes.toString(), 'voice')
  equal(requests[2].manifest.parts[0].text, 'after')
  await rejects(bot.createMessage('123', '<quote id="m0"/><file src="data:,file"/>'), /group files cannot be sent as replies/)
  equal(requests.length, 3)
})

test('opaque media survives repeated reads, carries Range and stays bound to its login', async t => {
  const { bot, server, ctx } = await fixture(t)
  const locator = { kind: 'image', filePath: '/synthetic/private', messageId: 'm1', elementId: 'p' }
  const requests = []
  server.post('/v1/messages/get', async () => Response.json({
    ...records[0], parts: [{ type: 'media', media: { kind: 'image', locator } }],
  }))
  server.post('/v1/files/asset', async req => {
    requests.push([req.headers.get('authorization'), req.headers.get('range'), await req.json()])
    return new Response('a', { status: 206 })
  })
  const image = async () => (await bot.getMessage('123', 'm1')).elements[0].attrs.src
  const src = await image()
  equal(src, await image())
  ok(src.startsWith('internal:qqnt/self/asset/files/'))
  ok(!src.includes('private'))
  const read = url => ctx.satori.handleInternalRoute(new Request(url, { headers: { range: 'bytes=0-0' } }))
  equal((await read(src)).status, 206)
  equal((await read(src.replace('/files/', '/stickers/'))).status, 404)
  bot.user = { id: 'other' }
  equal((await read(src.replace('/self/', '/other/'))).status, 404)
  deepEqual(requests, [['Bearer fixture', 'bytes=0-0', locator]])
})

test('inclusive sequence fallback advances through recalls without rounding 64-bit cursors', async t => {
  const { bot, server } = await fixture(t)
  const upper = []
  server.get('/v1/conversations/123/history', async ({ query }) => {
    if (query.has('latest')) return Response.json({ messages: [records[5]] })
    if (!query.has('beforeSeq')) return Response.json({ messages: [] })
    const seq = query.get('beforeSeq')
    upper.push(seq)
    if (upper.length === 1) return Response.json({ messages: [], sequenceRange: { min: records[3].msgSeq, max: seq } })
    return Response.json({ messages: [records[2]], sequenceRange: { min: seq, max: seq } })
  })
  const first = await bot.getMessageList('123')
  const gap = await bot.getMessageList('123', first.next)
  deepEqual(gap.data, [])
  ok(gap.next)
  const older = await bot.getMessageList('123', gap.next)
  deepEqual(upper, [records[4].msgSeq, records[2].msgSeq])
  equal(older.data[0].id, 'm3')
})

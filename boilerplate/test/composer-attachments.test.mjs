import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Request as ServerRequest } from '@cordisjs/server'
import { createHttpTransport } from '@satoriapp/rpc-http'
import { parse } from '@satorijs/core'
import { Context } from 'cordis'
import { EventSource } from 'undici'
import { WebSocketServer } from 'ws'
import { client, gateway, login, startFixtureServer, until, waitFor } from './support.mjs'

async function composer(t, sp, configure) {
  const dataDir = await mkdtemp(join(tmpdir(), 'satori-composer-'))
  const browser = new Context()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'EventSource')
  let server
  t.after(async () => {
    await browser.fiber.dispose()
    if (previous) Object.defineProperty(globalThis, 'EventSource', previous)
    else delete globalThis.EventSource
    await server?.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  server = await startFixtureServer({ dataDir, sp })
  const app = client(server.url, t.signal)
  await configure?.(app)
  Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: EventSource })
  const transport = createHttpTransport(browser, server.url)
  const channel = await until(async () =>
    (await transport.call('conversation.list')).find(item => item.status === 'ready'), t.signal)
  return { app, transport, channel }
}

test('multipart composer sends reach a real remote Satori adapter and preserve upstream messages', { timeout: 8000 }, async t => {
  const token = 'upload-gateway-token'
  const account = login('fixture-self', 0)
  const uploads = []
  const sent = []
  let failUpload = false
  const upstream = await gateway(t, async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) return response.writeHead(403).end()
    const route = request.url.slice('/v1/'.length)
    const json = (body, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    if (route === 'upload.create') {
      if (failUpload) return json({}, 501)
      const form = await new ServerRequest(request).formData()
      const files = []
      for (const [key, value] of form) {
        files.push({ key, name: value.name, type: value.type, bytes: Buffer.from(await value.arrayBuffer()) })
      }
      uploads.push(files)
      return json(Object.fromEntries(files.map(({ key }, index) => [key, `internal:test/fixture-self/asset/${index}`])))
    }
    const params = await new ServerRequest(request).json()
    if (route === 'guild.list' || route === 'message.list') return json({ data: [] })
    if (route === 'channel.list') return json({ data: [{ id: 'inbox', name: 'Upload inbox', type: 1 }] })
    if (route === 'message.create') {
      sent.push(params)
      // A platform can confirm an attachment without returning its content.
      return json([{ id: 'received', user: { id: account.user.id }, created_at: 1_750_000_000_000 }])
    }
    return json({}, 404)
  }, [account], token)
  const { transport, channel } = await composer(t, { url: upstream.url, token })
  const image = new Uint8Array(96 * 1024 + 31)
  for (let index = 0; index < image.length; index++) image[index] = index % 251
  const document = new Uint8Array([0, 127, 128, 255])
  await transport.call('message.create', {
    conversation_id: channel.conversation_id, content: 'literal <text> &', reply_to: 'quoted<&"',
    attachments: [
      { name: 'picture.png', mime_type: 'image/png', data: image.buffer },
      { name: 'document.bin', mime_type: 'application/octet-stream', data: document.buffer },
    ],
  })
  assert.deepEqual(uploads[0].map(({ name, type, bytes }) => [name, type, bytes]), [
    ['picture.png', 'image/png', Buffer.from(image.buffer)],
    ['document.bin', 'application/octet-stream', Buffer.from(document.buffer)],
  ])
  assert.deepEqual(parse(sent[0].content).map(({ type, attrs }) => {
    if (type === 'quote') return [type, attrs.id]
    if (type === 'text') return [type, attrs.content]
    return [type, attrs.src, attrs.title]
  }), [
    ['quote', 'quoted<&"'],
    ['text', 'literal <text> &'],
    ['img', 'internal:test/fixture-self/asset/0', 'picture.png'],
    ['file', 'internal:test/fixture-self/asset/1', 'document.bin'],
  ])
  const page = await transport.call('message.list', { conversation_id: channel.conversation_id })
  assert.deepEqual(page.data.map(item => item.content), [''])

  failUpload = true
  await assert.rejects(transport.call('message.create', {
    conversation_id: channel.conversation_id, content: '', attachments: [{ name: 'failure.bin', mime_type: '', data: document.buffer }],
  }))
  assert.equal(sent.length, 1)
  await assert.rejects(transport.call('message.create', {
    conversation_id: channel.conversation_id, content: '', attachments: [{ name: 'invalid', mime_type: '', data: 'not binary' }],
  }), /binary data/)
})

test('a partial confirmation reports uncertainty and delivers only confirmed messages', { timeout: 5000 }, async t => {
  const account = login('self', 0)
  const token = 'partial-fixture'
  const upstream = await gateway(t, (request, response) => {
    request.resume()
    const send = data => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    if (request.url === '/v1/channel.list') return send({ data: [{ id: 'inbox', type: 1 }] })
    if (request.url !== '/v1/message.create') return send({ data: [] })
    const user = account.user
    send([{ id: 'partial-a', user, content: 'confirmed' }, { user }, { id: 'partial-b', user }])
  }, [account], token)
  const { app, transport, channel } = await composer(t, { url: upstream.url, token })
  const events = await app.events()
  await assert.rejects(transport.call('message.create', { conversation_id: channel.conversation_id, content: 'do not repeat' }),
    /already have been sent/)
  await waitFor(events, 'message-created', ({ message }) => message.id === 'partial-a')
  await waitFor(events, 'message-created', ({ message }) => message.id === 'partial-b')
  const confirmed = (await transport.call('message.list', { conversation_id: channel.conversation_id })).data
  assert.deepEqual(confirmed.map(({ id, content }) => [id, content]), [['partial-a', 'confirmed'], ['partial-b', '']])
})

test('composer attachments and replies pass through HTTP and the real QQ adapter', { timeout: 8000 }, async t => {
  const token = 'upload-fixture-token'
  const conversation = { id: '701', kind: 'group', title: 'Upload fixture' }
  const sends = []
  const bridgeEvents = new WebSocketServer({ noServer: true })
  const bridge = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) return response.writeHead(401).end()
    const path = new URL(request.url, 'http://fixture').pathname
    const json = value => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    if (request.method === 'GET' && path === '/v1/status')
      return json({ protocolVersion: 36, ready: true, selfUid: 'fixture-self' })
    if (request.method === 'GET' && path === '/v1/dialogs') return json({ conversations: [conversation] })
    if (request.method === 'GET' && path === '/v1/conversations/701/history') return json({ messages: [] })
    if (request.method === 'POST' && path === '/v1/messages') {
      const manifest = JSON.parse(Buffer.from(request.headers['x-qqnt-manifest'], 'base64url').toString())
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      const id = `fixture-sent-${sends.length + 1}`
      sends.push({ manifest, body })
      const parts = (manifest.parts ?? manifest.media?.map(media => ({ type: 'media', media })) ?? manifest.textParts ?? [])
        .map(part => part.type === 'media'
          ? { ...part, media: { ...part.media, locator: { messageId: id, elementId: 'asset', sourcePath: '/fixture/private-source' } } }
          : part)
      return json({ id, conversationId: manifest.conversationId, senderId: 'fixture-self',
        timestamp: 1_750_000_000 + sends.length, replyToId: manifest.replyToId, parts })
    }
    response.writeHead(404).end()
  })
  bridge.on('upgrade', (request, socket, head) => {
    if (request.url !== '/v1/events/ws' || request.headers.authorization !== `Bearer ${token}`) return socket.destroy()
    bridgeEvents.handleUpgrade(request, socket, head, () => {})
  })
  await once(bridge.listen(0, '127.0.0.1'), 'listening')
  t.after(() => {
    for (const socket of bridgeEvents.clients) socket.terminate()
    bridgeEvents.close()
    bridge.closeAllConnections()
    bridge.close()
  })
  const { transport, channel } = await composer(t, {}, app => app.call('config.update', {
    id: 'adapter-crossgram-qqnt', disabled: false,
    config: { endpoint: `http://127.0.0.1:${bridge.address().port}`, token },
  }))

  const bytes = Uint8Array.of(1, 128, 255, 0)
  const content = 'reply <safely> & literally'
  const reply_to = 'reply<&"'
  const sent = await transport.call('message.create', {
    conversation_id: channel.conversation_id, content, reply_to,
    attachments: [{ name: 'test image.png', mime_type: 'image/png', data: bytes.buffer }],
  })
  assert.deepEqual(sends[0].body, Buffer.from(bytes.buffer))
  assert.equal(sends[0].manifest.replyToId, reply_to)
  assert.deepEqual(sends[0].manifest.parts.map(({ type, text, media }) =>
    type === 'text' ? [type, text] : [type, media.kind, media.name, media.mimeType]), [
    ['text', content], ['media', 'image', 'test image.png', 'image/png'],
  ])
  const elements = parse(sent.content)
  assert.deepEqual(elements.map(({ type, attrs }) => [type, attrs.id ?? attrs.content ?? attrs.title]), [
    ['quote', reply_to], ['text', content], ['img', 'test image.png'],
  ])
  assert.match(elements[2].attrs.src, /^internal:qqnt\/fixture-self\/asset\/files\//)
  assert.doesNotMatch(sent.content, /private-source/)

  const doc = new Uint8Array([0, 255, 37, 10])
  const fileSent = await transport.call('message.create', {
    conversation_id: channel.conversation_id, content: '', attachments: [{ name: 'note.bin', mime_type: 'application/octet-stream', data: doc.buffer }],
  })
  assert.deepEqual(sends[1].body, Buffer.from(doc.buffer))
  assert.equal(sends[1].manifest.media[0].kind, 'file')
  assert.deepEqual(parse(fileSent.content).map(({ type, attrs }) => [type, attrs.title]), [['file', 'note.bin']])
  const page = await transport.call('message.list', { conversation_id: channel.conversation_id })
  assert.deepEqual(page.data.map(message => message.content), [sent.content, fileSent.content])
  await assert.rejects(transport.call('message.create', { conversation_id: channel.conversation_id, content: '  ' }), /non-empty/)
  assert.equal(sends.length, 2)
})

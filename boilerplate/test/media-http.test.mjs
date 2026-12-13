import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { client, entry, gateway, login, sendEvent, startFixtureServer, until, waitFor } from './support.mjs'

test('Satori serves cached, ranged and authenticated media without following redirects', { timeout: 5000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'satori-media-e2e-'))
  const token = 'media-settings-token'
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIFsAAAAASUVORK5CYII=', 'base64')
  const path = '/media/internal/test/self/asset/files/sample.png'
  const query = '?signature=a%2Fb&size=original'
  const content = '<p>Hello <at id="friend" name="Friend"/></p><img src="internal:test/self/asset/files/sample.png"/>'
  const self = login('self', 0)
  const upstreamMedia = []
  const gatewayServer = await gateway(t, (request, response) => {
    if (request.headers.authorization !== 'Bearer ' + token) return response.writeHead(401).end()
    if (request.url.startsWith('/sp/v1/internal/test/self/asset/files/sample.png')) {
      const range = request.headers.range
      upstreamMedia.push({ url: request.url, range })
      if (range === 'bytes=1-2') {
        return response.writeHead(206, { 'Content-Type': 'image/png', 'Content-Range': `bytes 1-2/${png.length}` }).end(png.subarray(1, 3))
      }
      return response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length }).end(png)
    }
    if (request.url === '/sp/v1/internal/test/self/asset/files/redirect')
      return response.writeHead(302, { Location: '/sp/v1/internal/test/self/asset/files/sample.png' }).end()
    if (request.url === '/sp/v1/guild.list' || request.url === '/sp/v1/message.list')
      return response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"data":[]}')
    response.writeHead(404).end()
  }, [self], token, '/sp')
  let server = await startFixtureServer({ dataDir })
  t.after(async () => {
    await server.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  let app = client(server.url, t.signal)
  assert.equal((await app.request(path)).status, 404)
  const events = await app.events()
  const change = await app.call('config.update', { id: 'adapter-satori', disabled: false, config: { baseUrl: gatewayServer.url, token } })
  assert.deepEqual(entry(change.snapshot, 'adapter-satori').config.token, { $secret: 'keep' })
  assert.doesNotMatch(JSON.stringify(change), new RegExp(token))
  const socket = await gatewayServer.socket
  await until(async () => (await app.call('im.status')).connection.status === 'ready', t.signal)
  sendEvent(socket, self, 'message-created', { id: 'media' }, { id: 'rich', content })
  const event = await waitFor(events, 'message-created')
  assert.equal(event.message.channel_id, 'media')
  assert.equal((await app.call('message.list', { conversation_id: event.conversation_id })).data[0].content, content)

  const original = await app.request(path)
  assert.equal(original.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), png)
  const cached = await app.request(path, { headers: { Range: 'bytes=0-3' } })
  assert.deepEqual([cached.status, cached.headers.get('content-range'), Buffer.from(await cached.arrayBuffer())],
    [206, `bytes 0-3/${png.length}`, png.subarray(0, 4)])
  const ranged = await app.request(path + query, { headers: { Range: 'bytes=1-2' } })
  assert.deepEqual([ranged.status, Buffer.from(await ranged.arrayBuffer())], [206, png.subarray(1, 3)])
  assert.equal((await app.request('/media/internal/test/self/asset/files/redirect')).status, 502)

  const file = join(dataDir, 'satori.yml')
  const before = await readFile(file, 'utf8')
  const invalid = await app.call('config.update', { id: 'local:im', config: { media: { maxBytesMiB: 15 } } })
  assert.deepEqual(invalid.error.path, ['config', 'media', 'maxBytesMiB'])
  assert.equal(await readFile(file, 'utf8'), before)
  await app.call('config.update', { id: 'local:im', config: { media: { maxBytesMiB: 64, maxEntryBytesMiB: 8 } } })
  await until(async () => entry(await app.call('config.snapshot'), 'local:im')?.state === 'active', t.signal)
  assert.deepEqual(Buffer.from(await (await app.request(path)).arrayBuffer()), png)
  assert.deepEqual(upstreamMedia, [
    { url: '/sp/v1/internal/test/self/asset/files/sample.png', range: undefined },
    { url: '/sp/v1/internal/test/self/asset/files/sample.png' + query, range: 'bytes=1-2' },
  ], 'cached bytes survived the IM restart without refetching')
  await app.call('config.update', { id: 'local:im', disabled: true })
  await until(async () => (await app.request(path)).status === 404, t.signal)
  await server.close()
  server = await startFixtureServer({ dataDir })
  app = client(server.url, t.signal)
  assert.equal(entry(await app.call('config.snapshot'), 'local:im').config.media.maxEntryBytesMiB, 8)
  assert.equal((await app.request(path)).status, 404)
})

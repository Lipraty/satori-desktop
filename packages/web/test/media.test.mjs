import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AttachmentStore } from '@satoriapp/im'
import { createHttpHandler } from '../src/http.ts'

test('HTTP media delegates ranged HEAD without normalizing the raw target', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'satori-media-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cache = new AttachmentStore({ dir })
  const { handle } = await createHttpHandler({
    staticDir: dir,
    async mediaResolver({ key }) {
      if (key === 'internal:qq/42/photo?token=a%2Fb') return cache.resolve(key, () => new Response('abcdef'))
    },
  })
  const server = createServer(handle)
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  async function get(path, method = 'GET') {
    // Node fetch itself removes dot segments; send the raw HTTP request target.
    const req = request({ host: '127.0.0.1', port, method, path, headers: { Range: 'bytes=1-3' } })
    req.end()
    const [res] = await once(req, 'response')
    res.setEncoding('utf8')
    let body = ''
    for await (const chunk of res) body += chunk
    return [res.statusCode, res.headers['content-range'], body]
  }
  assert.deepEqual(await get('/media/internal/qq/42/photo?token=a%2Fb', 'HEAD'), [206, 'bytes 1-3/6', ''])
  assert.equal((await get('/media/internal/qq/42/%2e/photo?token=a%2Fb'))[0], 404)
})

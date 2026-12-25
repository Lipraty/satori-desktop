import Http from '@cordisjs/http'
import Server from '@cordisjs/server'
import Rpc from '@satoriapp/rpc'
import RpcHttp from '@satoriapp/rpc-http'
import UI from '@satoriapp/ui/server'
import { equal } from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from 'cordis'

async function fixture(t, ...plugins) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.use(Http)
  const server = await ctx.use(Server, { host: '127.0.0.1', port: 0 })
  await ctx.use(Rpc)
  for (const plugin of plugins) await ctx.use(plugin)
  return { ctx, server }
}

test('RpcHttp independently exposes the host RPC over std:server', async t => {
  const { ctx, server } = await fixture(t, RpcHttp)
  ctx.rpc.handle('probe', value => ({ value, local: true }), 'local')
  const response = await fetch(`${server.publicUrl}/rpc`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ route: 'probe', args: ['ok'] }),
  })
  equal(response.status, 200)
  equal((await response.json()).data.value, 'ok')
})

test('UI delivery does not mount a second RPC transport', async t => {
  const { server } = await fixture(t, UI)
  const response = await fetch(`${server.publicUrl}/rpc`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  equal(response.status, 404)
})

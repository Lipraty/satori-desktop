import Http from '@cordisjs/http'
import CrossgramQqntBot from '@satoriapp/adapter-crossgram-qqnt'
import QqntLogin from '@satoriapp/adapter-crossgram-qqnt/login'
import { Rpc } from '@satoriapp/rpc'
import { UI } from '@satoriapp/ui/server'
import Satori, { Context } from '@satorijs/core'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCj0AAAAASUVORK5CYII='

async function bridge(t, token) {
  const state = {
    status: { ready: false, loggedIn: false, token, error: `Upstream detail: ${token}` },
    available: true,
    qr: Buffer.from(png, 'base64'),
    qrType: 'image/png',
    refreshes: 0,
  }
  const server = createServer((req, res) => {
    if (!state.available || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end(`Upstream detail: ${token}`)
      return
    }
    switch (`${req.method} ${req.url}`) {
      case 'GET /v1/status':
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state.status))
        break
      case 'GET /v1/login/qrcode.png':
        res.writeHead(200, { 'content-type': state.qrType }).end(state.qr)
        break
      case 'POST /v1/login/qrcode/refresh':
        state.refreshes++
        res.writeHead(204).end()
        break
      default: res.writeHead(404).end()
    }
  })
  server.listen(0, '127.0.0.1')
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  await once(server, 'listening', { signal: t.signal })
  return { state, config: { endpoint: `http://127.0.0.1:${server.address().port}`, token } }
}

async function until(predicate, signal) {
  while (!predicate()) await setTimeout(5, undefined, { signal })
}

test('routes authenticated QR actions for current bots in the explicit capability scope', { timeout: 6000 }, async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const first = await bridge(t, 'secret-first')
  const second = await bridge(t, 'secret-second')
  await root.use(Http)
  const satori = root.use(Satori)
  await satori

  const firstFiber = root.use(CrossgramQqntBot, first.config)
  const firstBot = await firstFiber
  const firstId = String(firstBot.sn)
  const router = await root.use(Rpc)
  const entries = () => router.invoke('ui.entry.list').entries.map(({ name }) => name)
  await root.use(UI)
  const qr = id => router.invoke('qqnt.login.qr', { id })
  const refresh = id => router.invoke('qqnt.login.refresh', { id })

  assert.throws(() => qr(firstId), /Unknown RPC route/)
  const capability = root.use(QqntLogin)
  await capability
  const secondFiber = root.use(CrossgramQqntBot, second.config)
  const secondBot = await secondFiber
  const secondId = String(secondBot.sn)

  const scopedQr = root.get('networkLoginQr')
  await assert.rejects(scopedQr.refresh('wrong-adapter', firstBot.sn), /Unknown QQNT login account/)

  await refresh(firstId)
  assert.deepEqual([first.state.refreshes, second.state.refreshes], [1, 0])

  first.state.status = { ready: false, selfUid: 'first' }
  assert.equal((await firstBot.getLogin()).user.id, 'first')
  let updatedUser = 'missing login update'
  const stopListening = root.on('login-updated', session => {
    if (session.bot.sn === firstBot.sn) updatedUser = session.event.login.user?.id
  })
  first.state.status = { ready: false, loggedIn: false, selfUid: 'stale-first' }
  await firstBot.getLogin()
  stopListening()
  assert.equal(updatedUser, undefined)

  first.state.qrType = 'text/plain'
  await assert.rejects(qr(firstId), /PNG login QR code/)
  first.state.qrType = 'image/png'
  first.state.qr = Buffer.from('<html>not a PNG</html>')
  await assert.rejects(qr(firstId), /PNG login QR code/)
  first.state.available = false
  await assert.rejects(qr(firstId), { message: 'Could not load a PNG login QR code from the QQNT bridge.' })
  await assert.rejects(refresh(firstId), { message: 'Could not refresh the QQNT login QR code.' })

  const isolated = new Context()
  t.after(() => isolated.fiber.dispose())
  await isolated.use(Satori)
  const isolatedRouter = await isolated.use(Rpc)
  await isolated.use(QqntLogin)
  assert.throws(() => isolatedRouter.invoke('qqnt.login.qr', { id: secondId }), /Unknown QQNT login account/)

  await firstFiber.dispose()
  assert.throws(() => qr(firstId), /Unknown QQNT login account/)
  await secondFiber.dispose()

  const reactivated = root.use(CrossgramQqntBot, second.config)
  const reactivatedId = String((await reactivated).sn)
  assert.deepEqual(await qr(reactivatedId), { dataUrl: `data:image/png;base64,${png}` })
  assert.throws(() => qr(secondId), /Unknown QQNT login account/)

  await capability.dispose()
  assert.throws(() => qr(reactivatedId), /Unknown RPC route/)

  const rebound = root.use(QqntLogin)
  await rebound
  await satori.dispose()
  assert.throws(() => refresh(secondId), /Unknown RPC route/)
  await root.use(Satori)
  await until(() => entries().includes('qqnt'), t.signal)
  await rebound.dispose()
  assert.deepEqual(entries(), [])
})

test('rejects and cancels an oversized QR stream before consuming the full payload', async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const chunk = Buffer.alloc(64 * 1024)
  Buffer.from(png, 'base64').copy(chunk)
  let pulls = 0
  let cancelled = false
  root.on('http/fetch', url => {
    if (url.pathname !== '/v1/login/qrcode.png') return Response.json({ ready: false })
    return new Response(new ReadableStream({
      pull(controller) {
        controller.enqueue(chunk)
        if (++pulls === 32) controller.close()
      },
      cancel() { cancelled = true },
    }, { highWaterMark: 0 }), { headers: { 'content-type': 'image/png' } })
  })
  await root.use(Http)
  await root.use(Satori)
  const router = await root.use(Rpc)
  await root.use(QqntLogin)
  const bot = await root.use(CrossgramQqntBot)
  await assert.rejects(router.invoke('qqnt.login.qr', { id: String(bot.sn) }), /PNG login QR code/)
  assert.ok(cancelled && pulls < 32)
})

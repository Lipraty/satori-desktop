import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocketServer } from 'ws'
import { client, entry, gateway, login, sendEvent, startFixtureServer, until, waitForValue, watch } from './support.mjs'

async function accountServer(t) {
  const directory = await mkdtemp(join(tmpdir(), 'satori-account-access-'))
  let server
  t.after(async () => {
    await server?.close()
    await rm(directory, { recursive: true, force: true })
  })
  const first = login('first', 11)
  const handler = (_request, response) => response.writeHead(404).end()
  const firstGateway = await gateway(t, handler, [first], 'first-token')
  const secondGateway = await gateway(t, handler, [login('second', 12)], 'second-token')
  const remoteGateway = await gateway(t, handler, [login('remote', 15)], 'remote-sp-token')
  const plugins = [
    { id: 'http', name: '@cordisjs/http' },
    { id: 'satori', name: '@satorijs/core', inject: ['std:http'] },
    { id: 'first-adapter', name: '@satorijs/adapter-satori', config: { baseUrl: firstGateway.url, token: 'first-token' } },
    { id: 'second-adapter', name: '@satorijs/adapter-satori', config: { baseUrl: secondGateway.url, token: 'second-token' } },
  ]
  const origin = 'https://remote-ui.example'
  const remoteToken = 'remote-account-operator-token'
  server = await startFixtureServer({
    dataDir: directory, plugins, corsOrigin: origin,
    remoteAccounts: { token: remoteToken, adapters: {
      'first-adapter': { name: '@satorijs/adapter-satori', fields: ['token'], toggle: true },
      'remote-account': {
        name: '@satorijs/adapter-satori', create: { baseUrl: remoteGateway.url, token: 'remote-sp-token' }, remove: true,
      },
    } },
  })
  return {
    directory, first, firstGateway, url: server.url,
    app: client(server.url, t.signal),
    guest: client(server.url, t.signal, { Origin: origin }),
    remote: client(server.url, t.signal, { Origin: origin, Authorization: `Bearer ${remoteToken}` }),
  }
}

test('streams gateway login updates with their adapter identity', { timeout: 8000 }, async t => {
  const { url, first, firstGateway } = await accountServer(t)
  const reader = watch(t, url, 'adapter.logins')
  const initial = await waitForValue(reader, logins => logins.length === 2 && logins.every(item => item.user))
  assert.deepEqual(initial.map(({ adapter_id, user }) => [adapter_id, user.id]).sort(), [
    ['first-adapter', 'first'], ['second-adapter', 'second'],
  ])
  assert.notEqual(initial[0].sn, initial[1].sn)

  const socket = await firstGateway.socket
  const late = { ...login('late', 13), status: 4 }
  socket.send(JSON.stringify({ op: 4, body: { logins: [first, late] } }))
  const added = await waitForValue(reader, logins => logins.some(item => item.user?.id === 'late'))
  const lateLogin = added.find(item => item.user?.id === 'late')
  assert.deepEqual([lateLogin.adapter_id, lateLogin.status], ['first-adapter', 4])
  assert.ok(initial.every(item => item.sn !== lateLogin.sn))
  sendEvent(socket, { ...late, status: 1, user: { id: 'late', name: 'Late account' } }, 'login-updated')
  const changed = await waitForValue(reader, logins => logins.some(item => item.sn === lateLogin.sn && item.status === 1))
  await reader.return()
  assert.equal(changed.find(item => item.sn === lateLogin.sn).user.name, 'Late account')
})

test('replacing an adapter endpoint keeps its credential and removes its old login', { timeout: 8000 }, async t => {
  const { app, url } = await accountServer(t)
  const replacement = await gateway(t, (_request, response) => response.writeHead(404).end(),
    [login('replacement', 14)], 'first-token')
  const reader = watch(t, url, 'adapter.logins')
  await waitForValue(reader, items => items.some(item => item.user?.id === 'first'))
  const saved = await app.call('config.update', { id: 'first-adapter', config: { baseUrl: replacement.url } })
  assert.deepEqual(entry(saved.snapshot, 'first-adapter').config.token, { $secret: 'keep' })
  await replacement.socket
  const logins = await waitForValue(reader,
    items => items.some(item => item.adapter_id === 'first-adapter' && item.user?.id === 'replacement'))
  await reader.return()
  assert.equal(logins.some(item => item.user?.id === 'first'), false)
})

test('limits remote account operations to granted adapters and fields without exposing secrets', { timeout: 8000 }, async t => {
  const { directory, guest, remote, firstGateway } = await accountServer(t)
  const granted = await until(async () => {
    const [status, result] = await remote.raw('network.snapshot')
    if (status === 200 && entry(result.data, 'first-adapter')?.config?.token) return result.data
  }, t.signal)
  assert.equal((await guest.raw('network.snapshot'))[0], 403)
  assert.equal((await remote.raw('config.snapshot'))[0], 403)
  assert.equal((await remote.raw('config.update', { id: 'first-adapter', disabled: true }))[0], 403)
  assert.deepEqual(granted.entries.map(({ id, config }) => [id, config.token]), [['first-adapter', { $secret: 'keep' }]])
  assert.doesNotMatch(JSON.stringify(granted), /first-token|second-token|remote-sp-token|baseUrl/)
  assert.equal((await remote.raw('network.update', { id: 'second-adapter', disabled: true }))[0], 403)
  const [status, denied] = await remote.raw('network.update', {
    id: 'first-adapter', config: { token: 'rejected-secret', baseUrl: firstGateway.url },
  })
  assert.equal(status, 403)
  assert.doesNotMatch(JSON.stringify(denied), /rejected-secret|first-token|second-token/)
  assert.doesNotMatch(await readFile(join(directory, 'satori.yml'), 'utf8'), /rejected-secret/)
  assert.equal((await remote.raw('network.update', { id: 'first-adapter', isolate: { satori: true } }))[0], 403)
  const toggled = await remote.call('network.update', {
    id: 'first-adapter', disabled: true, config: { token: 'changed-token' },
  })
  assert.equal(entry(toggled.snapshot, 'first-adapter').disabled, true)
  assert.deepEqual(entry(toggled.snapshot, 'first-adapter').config.token, { $secret: 'keep' })
  assert.doesNotMatch(JSON.stringify(toggled), /first-token|changed-token/)
  const saved = await readFile(join(directory, 'satori.yml'), 'utf8')
  assert.ok(saved.includes(firstGateway.url) && saved.includes('changed-token'))

  assert.equal((await remote.raw('network.create', { id: 'remote-account', name: '@cordisjs/include' }))[0], 403)
  const created = await remote.call('network.create', { id: 'remote-account' })
  assert.equal(created.ok, true)
  const withCreated = await until(async () => {
    const snapshot = await remote.call('network.snapshot')
    if (entry(snapshot, 'remote-account')?.state === 'active') return snapshot
  }, t.signal)
  assert.doesNotMatch(JSON.stringify([created, withCreated]), /remote-sp-token/)
  assert.equal((await remote.raw('network.remove', { id: 'first-adapter' }))[0], 403)
  const removed = await remote.call('network.remove', { id: 'remote-account' })
  assert.equal(entry(removed.snapshot, 'remote-account'), undefined)
})

test('authorizes QR actions only for the granted adapter and redacts bridge failures', { timeout: 8000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'satori-account-qr-'))
  let server
  t.after(async () => {
    await server?.close()
    await rm(directory, { recursive: true, force: true })
  })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCj0AAAAASUVORK5CYII='
  const token = 'mock-qq-token'
  let refreshes = 0
  let failQr = false
  const sockets = new WebSocketServer({ noServer: true })
  const bridge = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) return response.writeHead(401).end()
    switch (`${request.method} ${request.url}`) {
      case 'GET /v1/status':
        return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ready: false, loggedIn: false }))
      case 'GET /v1/login/qrcode.png':
        if (failQr) return response.writeHead(500).end(`Upstream failure: ${token}`)
        return response.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from(png, 'base64'))
      case 'POST /v1/login/qrcode/refresh':
        refreshes++
        return response.writeHead(204).end()
      default:
        return response.writeHead(404).end()
    }
  })
  bridge.on('upgrade', (request, socket, head) => {
    if (request.url !== '/v1/events/ws' || request.headers.authorization !== `Bearer ${token}`) {
      socket.destroy()
      return
    }
    sockets.handleUpgrade(request, socket, head, () => {})
  })
  await once(bridge.listen(0, '127.0.0.1'), 'listening')
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate()
    sockets.close()
    bridge.closeAllConnections()
    await new Promise(resolve => bridge.close(resolve))
  })
  const endpoint = `http://127.0.0.1:${bridge.address().port}`
  const plugins = [
    { id: 'http', name: '@cordisjs/http' },
    { id: 'satori', name: '@satorijs/core', inject: ['std:http'] },
    { id: 'qq-instance', name: '@satoriapp/adapter-crossgram-qqnt', config: { endpoint, token } },
    { id: 'no-qr', name: '@satoriapp/adapter-crossgram-qqnt', config: { endpoint, token } },
    { id: 'qqnt-login', name: '@satoriapp/adapter-crossgram-qqnt/login' },
  ]
  const origin = 'https://remote-ui.example'
  const remoteToken = 'remote-account-operator-token'
  server = await startFixtureServer({
    dataDir: directory, plugins, corsOrigin: origin,
    remoteAccounts: { token: remoteToken, adapters: {
      'qq-instance': { name: '@satoriapp/adapter-crossgram-qqnt', qr: true },
      'no-qr': { name: '@satoriapp/adapter-crossgram-qqnt' },
    } },
  })
  const app = client(server.url, t.signal)
  const guest = client(server.url, t.signal, { Origin: origin })
  const remote = client(server.url, t.signal, { Origin: origin, Authorization: `Bearer ${remoteToken}` })
  const accounts = await until(async () => {
    const logins = await app.call('adapter.logins')
    const qq = logins.find(item => item.adapter_id === 'qq-instance')
    const other = logins.find(item => item.adapter_id === 'no-qr')
    if (qq && other) return { qq, other }
  }, t.signal)
  await until(async () => {
    const [status, result] = await remote.raw('network.snapshot')
    return status === 200 && entry(result.data, 'qq-instance')
  }, t.signal)
  assert.equal((await remote.raw('qqnt.login.qr', { id: String(accounts.qq.sn) }))[0], 403)
  assert.equal((await guest.raw('network.qr.refresh', { id: 'qq-instance', sn: accounts.qq.sn }))[0], 403)
  assert.equal((await remote.raw('network.qr.refresh', { id: 'no-qr', sn: accounts.qq.sn }))[0], 403)
  assert.equal((await remote.raw('network.qr.refresh', { id: 'qq-instance', sn: accounts.other.sn }))[0], 404)
  assert.deepEqual(await remote.call('network.qr', { id: 'qq-instance', sn: accounts.qq.sn }), {
    dataUrl: `data:image/png;base64,${png}`,
  })
  await remote.call('network.qr.refresh', { id: 'qq-instance', sn: accounts.qq.sn })
  assert.equal(refreshes, 1)
  failQr = true
  const [status, failure] = await remote.raw('network.qr', { id: 'qq-instance', sn: accounts.qq.sn })
  assert.equal(status, 404)
  assert.doesNotMatch(JSON.stringify(failure), /mock-qq-token|Upstream failure/)
})

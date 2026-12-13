import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout } from 'node:timers/promises'
import { WebSocketServer } from 'ws'
import { createHttpTransport } from '@satoriapp/rpc-http'
import { Context } from 'cordis'
import { EventSource } from 'undici'
import { start } from '../index.js'
import { initialize } from '../initialize.js'

export { client } from '../../fixtures/http.mjs'

export async function startFixtureServer({ dataDir, sp, plugins, corsOrigin, remoteAccounts }) {
  const path = join(dataDir, 'satori.yml')
  if (plugins) {
    await writeFile(path, JSON.stringify([
      ...plugins,
      { id: 'client', name: '@satoriapp/group-client' },
      { id: 'listener', name: '@cordisjs/server', config: { host: '127.0.0.1', port: 0 } },
      { id: 'web-ui', name: '@satoriapp/web', config: { corsOrigin, remoteAccounts } },
    ]), { flag: 'wx' })
  } else if (!existsSync(path)) {
    await initialize(dataDir, { PORT: '0', SAD_SP_URL: sp?.url, SAD_SP_TOKEN: sp?.token })
  }
  const { ctx, close } = await start({ home: dataDir })
  return { url: ctx.get('std:server').publicUrl, close }
}

export function watch(t, url, route) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const original = Object.getOwnPropertyDescriptor(globalThis, 'EventSource')
  Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: EventSource })
  try {
    const transport = createHttpTransport(ctx, url)
    return transport.call(route, { watch: true })[Symbol.asyncIterator]()
  } finally {
    if (original) Object.defineProperty(globalThis, 'EventSource', original)
    else delete globalThis.EventSource
  }
}

export async function waitFor(events, topic, matches = () => true) {
  for (;;) {
    const { value, done } = await events.next()
    if (done) throw new Error(`SSE ended before delivering ${topic}`)
    if (value.topic === topic && matches(value.payload)) return value.payload
  }
}

export async function waitForValue(reader, matches) {
  for (;;) {
    const { value, done } = await reader.next()
    if (done) throw new Error('The read ended before delivering the expected value')
    if (matches(value)) return value
  }
}

export async function until(test, signal) {
  for (;;) {
    const value = await test()
    if (value) return value
    await setTimeout(10, undefined, { signal })
  }
}

export function entry(snapshot, id) {
  return snapshot.entries.find(item => item.id === id)
}

export async function gateway(t, handler, logins, token, prefix = '') {
  const connected = Promise.withResolvers()
  const http = createServer(handler)
  const ws = new WebSocketServer({ server: http, path: prefix + '/v1/events' })
  ws.on('connection', socket => socket.once('message', data => {
    const identify = JSON.parse(data)
    if (identify.op !== 3 || identify.body.token !== token) return socket.close(4004)
    socket.send(JSON.stringify({ op: 4, body: { logins } }))
    connected.resolve(socket)
  }))
  t.after(async () => {
    for (const socket of ws.clients) socket.terminate()
    ws.close()
    http.closeAllConnections()
    await new Promise(resolve => http.close(resolve))
  })
  await once(http.listen(0, '127.0.0.1'), 'listening')
  return { url: `http://127.0.0.1:${http.address().port}${prefix}`, socket: connected.promise }
}

export const login = (id, sn) => ({ sn, adapter: 'test', status: 1, platform: 'test', user: { id }, features: ['message.delete'] })

export function sendEvent(socket, login, type, channel, message) {
  socket.send(JSON.stringify({ op: 0, body: {
    sn: Date.now(), type, login, channel, user: { id: 'friend', name: 'Friend' }, message,
  } }))
}

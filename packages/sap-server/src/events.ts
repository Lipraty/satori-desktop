import type { Server } from '@cordisjs/server'
import type { IM } from '@satoriapp/im'
import { encodeEvent, encodeLogins, imEventNames, type ImEvents } from '@satoriapp/protocol'
import type { Context } from 'cordis'
import type WebSocket from 'ws'

const MAX_INCOMING_BYTES = 64 * 1024
const MAX_PENDING_BYTES = 2 * 1024 * 1024
const MAX_PENDING_EVENTS = 256
const IDENTIFY_TIMEOUT = 10_000

interface Peer {
  socket: WebSocket
  state: 'loading' | 'ready'
  pending: string[]
  pendingBytes: number
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function serveEvents(ctx: Context, server: Server, im: IM, checkToken: (token: unknown) => boolean, signal: AbortSignal) {
  const sockets = new Set<WebSocket>()
  const peers = new Set<Peer>()
  let sn = 0

  function send(socket: WebSocket, frame: string, bytes = Buffer.byteLength(frame)): boolean {
    if (socket.readyState !== socket.OPEN) return false
    if (bytes > MAX_PENDING_BYTES || socket.bufferedAmount + bytes > MAX_PENDING_BYTES) {
      socket.terminate()
      return false
    }
    try {
      socket.send(frame, error => { if (error) socket.terminate() })
      return true
    } catch {
      socket.terminate()
      return false
    }
  }

  function publish(type: keyof ImEvents, event: ImEvents[keyof ImEvents]) {
    if (signal.aborted) return
    const current = ++sn
    if (!peers.size) return
    let frame: string
    try {
      frame = JSON.stringify({ op: 0, body: encodeEvent(type, event, current) })
    } catch {
      // A peer must reconnect and refresh rather than silently miss a fact.
      for (const peer of peers) peer.socket.terminate()
      return
    }
    const bytes = Buffer.byteLength(frame)
    for (const peer of peers) {
      if (peer.state === 'ready') {
        send(peer.socket, frame, bytes)
      } else if (peer.pending.length >= MAX_PENDING_EVENTS || peer.pendingBytes + bytes > MAX_PENDING_BYTES) {
        peer.socket.terminate()
      } else {
        peer.pending.push(frame)
        peer.pendingBytes += bytes
      }
    }
  }

  for (const type of imEventNames) {
    ctx.on(`im/${type}`, (event: ImEvents[keyof ImEvents]) => publish(type, event))
  }

  server.ws('/v1/events', async (_request, accept) => {
    const socket = await accept()
    if (signal.aborted) {
      socket.terminate()
      return
    }
    sockets.add(socket)
    let peer: Peer | undefined
    let stopped = false
    const timer = setTimeout(() => close(peer ? 1011 : 1008, peer ? 'Ready timed out' : 'Unauthorized'), IDENTIFY_TIMEOUT)
    timer.unref()

    function releasePeer() {
      clearTimeout(timer)
      if (peer) {
        peers.delete(peer)
        peer.pending.length = 0
        peer.pendingBytes = 0
      }
    }

    function remove() {
      releasePeer()
      sockets.delete(socket)
    }

    function close(code: number, reason: string) {
      if (stopped) return
      stopped = true
      releasePeer()
      if (socket.readyState === socket.OPEN) socket.close(code, reason)
    }

    socket.on('close', remove)
    socket.on('error', () => {
      stopped = true
      remove()
      socket.terminate()
    })
    socket.on('message', (data, binary) => {
      if (stopped || signal.aborted) return
      const length = Array.isArray(data) ? data.reduce((sum, part) => sum + part.byteLength, 0) : data.byteLength
      if (length > MAX_INCOMING_BYTES) return close(1009, 'Payload too large')
      if (binary) return close(1003, 'Expected text')
      let payload: unknown
      try {
        const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
        payload = JSON.parse(bytes.toString('utf8'))
      } catch {
        return close(1002, 'Invalid payload')
      }
      if (!record(payload) || typeof payload.op !== 'number') return close(1002, 'Invalid payload')
      if (!peer) {
        if (payload.op !== 3 || !record(payload.body) || !checkToken(payload.body.token)) return close(1008, 'Unauthorized')
        // Register before requesting the snapshot so asynchronous startup cannot lose events.
        const watermark = sn
        const selected: Peer = peer = { socket, state: 'loading', pending: [], pendingBytes: 0 }
        peers.add(selected)
        void (async () => {
          try {
            const logins = await im.getLoginList()
            if (signal.aborted || stopped || !peers.has(selected)) return
            const ready = JSON.stringify({ op: 4, body: { logins: encodeLogins(logins), sn: watermark } })
            if (!send(socket, ready)) return
            for (const frame of selected.pending) {
              if (!send(socket, frame)) return
            }
            selected.pending.length = 0
            selected.pendingBytes = 0
            selected.state = 'ready'
            clearTimeout(timer)
          } catch {
            close(1011, 'IM unavailable')
          }
        })()
      } else if (payload.op === 1) {
        send(socket, '{"op":2,"body":{}}')
      } else {
        close(1002, 'Invalid opcode')
      }
    })
  })

  return () => {
    for (const socket of sockets) socket.terminate()
    sockets.clear()
    peers.clear()
  }
}

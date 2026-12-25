import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { clearInterval, setInterval } from 'node:timers'
import type {} from '@cordisjs/server'
import {
  boundedResponse, decodeJson, decodeMultipart, encodeEvent, encodeFrame, encodeJson, evaluate, ndjsonHeartbeat, parseRpc,
  RpcError, runCall, sseConnected, sseHeartbeat, type Rpc, type RpcInvoker, type RpcRequest,
} from '@satoriapp/rpc'
import { defineComponent } from 'cordis'
import { isLoopbackHost, MAX_BINARIES, MAX_BINARY_BYTES, MAX_FRAME_BYTES, MAX_METADATA_BYTES, MAX_MULTIPART_BYTES } from './wire.ts'

interface Peer extends RpcInvoker {
  allowsEvent?(topic: string): boolean
}

interface HttpTransportOptions {
  corsOrigin?: string
  token?: string
  peer?: (request: IncomingMessage, rpc: Rpc) => Peer
}

export function isLocalAdmin(request: IncomingMessage, origin: URL | undefined) {
  const { headers, socket } = request
  return !!origin && isLoopbackHost(origin.hostname) && !!socket.remoteAddress && isLoopbackHost(socket.remoteAddress)
    && (headers.origin === undefined || headers.origin === origin.origin)
    && headers['sec-fetch-site'] !== 'cross-site'
    && !Object.keys(headers).some(key => key === 'forwarded' || key === 'via' || key === 'x-real-ip' || key.startsWith('x-forwarded-'))
}

export function serverPeer(token?: string) {
  if (token !== undefined && !/^[!-~]+$/.test(token)) throw new Error('Invalid RPC token.')
  const expected = token && Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, rpc: RpcInvoker) => {
    const origin = requestOrigin(request)
    const { authorization } = request.headers
    const address = request.socket.remoteAddress
    const secure = origin?.protocol === 'https:' || !!address && isLoopbackHost(address)
    const supplied = expected && secure && authorization && Buffer.from(authorization)
    const peer = {
      local: isLocalAdmin(request, origin),
      crossOrigin: request.headers.origin !== undefined && request.headers.origin !== origin?.origin,
      authenticated: !!expected && !!supplied && supplied.length === expected.length && timingSafeEqual(supplied, expected),
    }
    return {
      invoke: (route: string, args: unknown[], controller?: AbortController) => rpc.invoke(route, args, controller, peer),
      allowsEvent: (topic: string) => peer.local || !/^config[.-]|\.login\./.test(topic),
    }
  }
}

export function requestOrigin(request: IncomingMessage) {
  const scheme = 'encrypted' in request.socket && request.socket.encrypted ? 'https:' : 'http:'
  const host = request.headers.host
  if (host && !/[\s/\\?#@%]/.test(host)) return URL.parse(`${scheme}//${host}`) ?? undefined
}

export function sendJson(response: ServerResponse, status: number, body: object) {
  endJson(response, status, JSON.stringify(body))
}

function endJson(response: ServerResponse, status: number, data: string) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(data)
}

function sendRpcError(response: ServerResponse, status: number, error: string) {
  const data = encodeJson({ ok: false, error })
  if (Buffer.byteLength(data) > MAX_FRAME_BYTES)
    sendJson(response, status, { ok: false, error: 'RPC result is too large.' })
  else endJson(response, status, data)
}

function writeResponse(response: ServerResponse, frame: string): Promise<void> | undefined {
  if (response.destroyed || response.writableEnded) throw new Error('RPC connection closed.')
  if (response.write(frame)) return
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const cleanup = () => {
    response.off('drain', onDrain)
    response.off('close', onClose)
    response.off('error', onError)
  }
  const onDrain = () => { cleanup(); resolve() }
  const onClose = () => { cleanup(); reject(new Error('RPC connection closed.')) }
  const onError = (error: Error) => { cleanup(); reject(error) }
  response.once('drain', onDrain)
  response.once('close', onClose)
  response.once('error', onError)
  return promise
}

function drain(body: ReadableStream<Uint8Array<ArrayBuffer>>) {
  // The client may disconnect before the discard completes.
  void body.pipeTo(new WritableStream()).catch(() => {})
}

async function readRpc(request: IncomingMessage, body: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<RpcRequest> {
  const contentType = request.headers['content-type'] ?? ''
  const mime = contentType.split(';', 1)[0].trim().toLowerCase()
  const multipart = mime === 'multipart/form-data'
  if (!multipart && mime !== 'application/json') throw new Error('Expected JSON or multipart RPC input.')
  const maxBytes = multipart ? MAX_MULTIPART_BYTES : MAX_METADATA_BYTES
  if (Number(request.headers['content-length']) > maxBytes) throw new Error('RPC request body is too large.')

  const input = boundedResponse(body, maxBytes, contentType)
  return multipart
    ? decodeMultipart(await input.formData(), MAX_METADATA_BYTES, MAX_BINARIES, MAX_BINARY_BYTES)
    : parseRpc(decodeJson(await input.text()))
}

interface ActiveCall {
  controller: AbortController
  streaming: boolean
}

function heartbeat(response: ServerResponse, frame: string) {
  if (!response.destroyed && !response.writableEnded && !response.writableNeedDrain) response.write(frame)
}

function createRpcHttpHandler(rpc: Rpc, { corsOrigin, token = process.env.SAD_ACCOUNT_TOKEN, peer = serverPeer(token) }: HttpTransportOptions) {
  const streams = new Map<ServerResponse, Peer>()
  const activeCalls = new Map<ServerResponse, ActiveCall>()
  const heartbeatTimer = setInterval(() => {
    for (const response of streams.keys()) heartbeat(response, sseHeartbeat)
    for (const [response, { streaming }] of activeCalls) if (streaming) heartbeat(response, ndjsonHeartbeat)
  }, 15_000)
  heartbeatTimer.unref()

  async function handle(pathname: '/rpc' | '/rpc/events', request: IncomingMessage, response: ServerResponse, body: ReadableStream<Uint8Array<ArrayBuffer>>) {
    const method = pathname === '/rpc' ? 'POST' : 'GET'
    const { origin } = request.headers
    const crossOrigin = origin !== undefined && origin !== requestOrigin(request)?.origin
    response.setHeader('Vary', 'Origin')
    if (crossOrigin) {
      if (origin === '*' || origin !== corsOrigin) {
        drain(body)
        sendRpcError(response, 403, 'Origin not allowed.')
        return
      }
      response.setHeader('Access-Control-Allow-Origin', origin)
      if (request.method === 'OPTIONS' && request.headers['access-control-request-method'] === method) {
        response.writeHead(204, {
          'Access-Control-Allow-Methods': method,
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        })
        response.end()
        return
      }
    }
    if (request.method !== method) {
      response.setHeader('Allow', method)
      drain(body)
      sendRpcError(response, 405, 'Method not allowed.')
      return
    }
    const connection = peer(request, rpc)
    if (pathname === '/rpc/events') {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      })
      streams.set(response, connection)
      response.once('close', () => streams.delete(response))
      response.write(sseConnected)
      return
    }
    const controller = new AbortController()
    const onClose = () => controller.abort(new Error('RPC connection closed.'))
    response.once('close', onClose)
    const call: ActiveCall = { controller, streaming: false }
    activeCalls.set(response, call)
    try {
      let input: RpcRequest
      try {
        input = await readRpc(request, body)
      } catch (error) {
        drain(body)
        if (!response.destroyed)
          sendRpcError(response, 400, error instanceof Error ? error.message : 'Invalid RPC request.')
        return
      }
      const framed = request.headers.accept?.split(',').some(value =>
        value.split(';', 1)[0].trim().toLowerCase() === 'application/x-ndjson')
      if (framed) {
        try {
          // A browser may resend a POST on a reused connection if it has
          // received no response yet. Commit the stream before evaluation,
          // including for an action that has no intermediate value.
          response.writeHead(200, {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Cache-Control': 'no-store, no-transform',
            'X-Accel-Buffering': 'no',
          })
          response.flushHeaders()
          call.streaming = true
          for await (const frame of evaluate(connection, input.route, input.args, controller)) {
            if (response.destroyed) break
            const { data, invalid } = encodeFrame(frame, MAX_FRAME_BYTES, controller)
            const draining = writeResponse(response, data)
            if (draining) await draining
            if (invalid) break
          }
        } catch (error) {
          if (!response.destroyed) throw error
        } finally {
          if (!response.destroyed && !response.writableEnded) response.end()
        }
        return
      }

      try {
        const data = await runCall(connection, input.route, input.args, controller)
        if (!response.destroyed) {
          const json = encodeJson({ ok: true, data: data ?? null })!
          if (Buffer.byteLength(json) > MAX_FRAME_BYTES) throw new Error('RPC result is too large.')
          endJson(response, 200, json)
        }
      } catch (error) {
        if (!response.destroyed) {
          sendRpcError(response, error instanceof RpcError ? error.status : 500,
            error instanceof Error ? error.message : 'RPC call failed.')
        }
      }
    } finally {
      response.off('close', onClose)
      activeCalls.delete(response)
    }
  }

  function emit(topic: string, payload: unknown) {
    let frame: string | undefined
    for (const [response, connection] of streams) {
      if (connection.allowsEvent && !connection.allowsEvent(topic)) continue
      if (response.writableNeedDrain) {
        response.destroy()
        continue
      }
      response.write(frame ??= encodeEvent(topic, payload))
    }
  }

  function close() {
    clearInterval(heartbeatTimer)
    for (const [response, { controller }] of activeCalls) {
      controller.abort(new Error('RPC transport closed.'))
      // A healthy reader can still receive the evaluation's terminal error.
      // A half-uploaded body or a blocked writer cannot drain during shutdown.
      if (!response.req.complete || response.writableNeedDrain) response.destroy()
    }
    for (const response of streams.keys()) response.destroy()
    streams.clear()
  }
  return { handle, emit, close }
}

export default defineComponent({
  name: 'rpc-http',
  inject: ['rpc', 'std:server'],
  *apply(ctx, options: HttpTransportOptions = {}) {
    const rpc = ctx.rpc
    const http = createRpcHttpHandler(rpc, options)
    yield http.close
    yield rpc.transport(http.emit)
    ctx.std.server.use(async (request, response, next) => {
      const path = request.path
      if (path !== '/rpc' && path !== '/rpc/events') return next()
      await http.handle(path, request._req, response._res, request.body!)
    })
  },
})

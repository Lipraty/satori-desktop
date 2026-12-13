import type { IncomingMessage, ServerResponse } from 'node:http'
import { clearInterval, setInterval } from 'node:timers'
import type {} from '@cordisjs/server'
import { evaluate, runCall, type Rpc, type RpcInvoker } from '@satoriapp/rpc'
import { defineComponent } from 'cordis'
import { checkJson, MAX_BINARIES, MAX_BINARY_BYTES, MAX_FRAME_BYTES, MAX_METADATA_BYTES, MAX_MULTIPART_BYTES } from './wire.ts'

interface RpcRequest {
  route: string
  payload: unknown
}

interface Peer extends RpcInvoker {
  allowsEvent?(topic: string): boolean
  mapEvent?(topic: string, payload: unknown): unknown
}

interface HttpOptions {
  corsOrigin?: string
  peer(request: IncomingMessage): Peer
}

export class RpcHttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function requestOrigin(request: IncomingMessage) {
  const scheme = 'encrypted' in request.socket && request.socket.encrypted ? 'https:' : 'http:'
  const host = request.headers.host
  if (host && !/[\s/\\?#@%]/.test(host)) return URL.parse(`${scheme}//${host}`) ?? undefined
}

export function sendJson(response: ServerResponse, status: number, body: object) {
  const data = JSON.stringify(body)
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(data)
}

function encodeOutput(input: object): string {
  return JSON.stringify(input, function (key, value: unknown) {
    checkJson((this as Record<string, unknown>)[key])
    return value
  })!
}

function writeFrame(response: ServerResponse, frame: string): Promise<void> | undefined {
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

function parseRpc(input: unknown): RpcRequest {
  if (!input || typeof input !== 'object' || !('route' in input) || typeof input.route !== 'string' || !input.route)
    throw new Error('Expected an RPC route name.')
  return { route: input.route, payload: 'payload' in input ? input.payload : undefined }
}

function invalidFiles(): never {
  throw new Error('Invalid RPC binary envelope.')
}

async function decodeMultipart(form: FormData): Promise<RpcRequest> {
  const metadata = form.getAll('rpc')
  const paths = form.getAll('binaries')
  if (metadata.length !== 1 || typeof metadata[0] !== 'string' || paths.length !== 1 || typeof paths[0] !== 'string')
    invalidFiles()
  if (Buffer.byteLength(metadata[0]) + Buffer.byteLength(paths[0]) > MAX_METADATA_BYTES)
    throw new Error('RPC request body is too large.')
  const input = parseRpc(JSON.parse(metadata[0]))
  const pointers: unknown = JSON.parse(paths[0])
  if (!Array.isArray(pointers) || !pointers.length || pointers.length > MAX_BINARIES) invalidFiles()
  const files = new Map<string, File>()
  let size = 0
  for (const [key, value] of form) {
    if (key === 'rpc' || key === 'binaries') continue
    if (!(value instanceof File) || files.has(key)) invalidFiles()
    size += value.size
    files.set(key, value)
  }
  if (files.size !== pointers.length) invalidFiles()
  if (size > MAX_BINARY_BYTES) throw new Error('RPC request body is too large.')
  for (const [index, path] of pointers.entries()) {
    const file = files.get(String(index))
    if (!file || !Array.isArray(path) || path[0] !== 'payload' || !path.every(key => typeof key === 'string')) invalidFiles()
    let target: unknown = input
    for (const key of path.slice(0, -1)) {
      if (!target || typeof target !== 'object' || !Object.hasOwn(target, key)) invalidFiles()
      target = (target as Record<string, unknown>)[key]
    }
    const key = path[path.length - 1]
    if (!target || typeof target !== 'object' || !Object.hasOwn(target, key) || (target as Record<string, unknown>)[key] !== null)
      invalidFiles()
    ;(target as Record<string, unknown>)[key] = await file.arrayBuffer()
  }
  return input
}

function drain(request: IncomingMessage, body?: ReadableStream<Uint8Array<ArrayBuffer>>) {
  if (body) {
    // The client may disconnect before the discard completes.
    void body.pipeTo(new WritableStream()).catch(() => {})
  } else {
    request.resume()
  }
}

async function readRpc(request: IncomingMessage, body?: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<RpcRequest> {
  const contentType = request.headers['content-type'] ?? ''
  const mime = contentType.split(';', 1)[0].trim().toLowerCase()
  const multipart = mime === 'multipart/form-data'
  if (!multipart && mime !== 'application/json') throw new Error('Expected JSON or multipart RPC input.')
  const maxBytes = multipart ? MAX_MULTIPART_BYTES : MAX_METADATA_BYTES
  if (Number(request.headers['content-length']) > maxBytes) throw new Error('RPC request body is too large.')

  async function* boundedChunks() {
    const source = body ? body.values({ preventCancel: true }) : request.iterator({ destroyOnReturn: false })
    let size = 0
    for await (const value of source) {
      const chunk: Uint8Array<ArrayBuffer> = value
      size += chunk.byteLength
      if (size > maxBytes) throw new Error('RPC request body is too large.')
      yield chunk
    }
  }
  const chunks = boundedChunks()
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      const { done, value } = await chunks.next()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    async cancel() { await chunks.return(undefined) },
  }, { highWaterMark: 0 })
  const input = new Response(stream, { headers: { 'Content-Type': contentType } })
  return multipart ? decodeMultipart(await input.formData()) : parseRpc(await input.json())
}

interface ActiveCall {
  controller: AbortController
  streaming: boolean
}

function heartbeat(response: ServerResponse, frame: string) {
  if (!response.destroyed && !response.writableEnded && !response.writableNeedDrain) response.write(frame)
}

export function createRpcHttpHandler({ peer, corsOrigin }: HttpOptions) {
  const streams = new Map<ServerResponse, Peer>()
  const activeCalls = new Map<ServerResponse, ActiveCall>()
  const heartbeatTimer = setInterval(() => {
    for (const response of streams.keys()) heartbeat(response, ': keepalive\n\n')
    for (const [response, { streaming }] of activeCalls) if (streaming) heartbeat(response, '\n')
  }, 15_000)
  heartbeatTimer.unref()

  async function handle(pathname: '/rpc' | '/rpc/events', request: IncomingMessage, response: ServerResponse, body?: ReadableStream<Uint8Array<ArrayBuffer>>) {
    const method = pathname === '/rpc' ? 'POST' : 'GET'
    const { origin } = request.headers
    const crossOrigin = origin !== undefined && origin !== requestOrigin(request)?.origin
    response.setHeader('Vary', 'Origin')
    if (crossOrigin) {
      if (origin === '*' || origin !== corsOrigin) {
        drain(request, body)
        sendJson(response, 403, { ok: false, error: 'Origin not allowed.' })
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
      drain(request, body)
      sendJson(response, 405, { ok: false, error: 'Method not allowed.' })
      return
    }
    const connection = peer(request)
    if (pathname === '/rpc/events') {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      })
      streams.set(response, connection)
      response.once('close', () => streams.delete(response))
      response.write(': connected\n\n')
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
        drain(request, body)
        if (!response.destroyed)
          sendJson(response, 400, { ok: false, error: error instanceof Error ? error.message : 'Invalid RPC request.' })
        return
      }
      const framed = request.headers.accept?.split(',').some(value =>
        value.split(';', 1)[0].trim().toLowerCase() === 'application/x-ndjson')
      if (framed) {
        let status: number | undefined
        let sent = false
        try {
          for await (const frame of evaluate(connection, input.route, input.payload, controller, error => {
            if (error instanceof RpcHttpError) status = error.status
          })) {
            if (response.destroyed) break
            if (!sent && frame.type === 'error' && status !== undefined) {
              sendJson(response, status, { ok: false, error: frame.error })
              return
            }
            let encoded: string
            let invalid = false
            try {
              encoded = encodeOutput(frame)
              if (Buffer.byteLength(encoded) > MAX_FRAME_BYTES) throw new Error('RPC frame is too large.')
            } catch (error) {
              invalid = true
              controller.abort(error)
              encoded = JSON.stringify({
                seq: frame.seq, type: 'error', error: error instanceof Error ? error.message : 'RPC result is not JSON-compatible.',
              })
            }
            if (!sent) {
              response.writeHead(200, {
                'Content-Type': 'application/x-ndjson; charset=utf-8',
                'Cache-Control': 'no-store, no-transform',
                'X-Accel-Buffering': 'no',
              })
              sent = true
              call.streaming = frame.type === 'value'
            }
            const draining = writeFrame(response, encoded + '\n')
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
        const data = await runCall(connection, input.route, input.payload, controller)
        if (!response.destroyed) {
          const json = encodeOutput({ ok: true, data: data ?? null })
          if (Buffer.byteLength(json) > MAX_FRAME_BYTES) throw new Error('RPC result is too large.')
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          response.end(json)
        }
      } catch (error) {
        if (!response.destroyed) {
          sendJson(response, error instanceof RpcHttpError ? error.status : 500, {
            ok: false, error: error instanceof Error ? error.message : 'RPC call failed.',
          })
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
      const mapped = connection.mapEvent ? connection.mapEvent(topic, payload) : payload
      response.write(mapped === payload
        ? frame ??= 'data: ' + JSON.stringify({ topic, payload }) + '\n\n'
        : 'data: ' + JSON.stringify({ topic, payload: mapped }) + '\n\n')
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

interface HttpTransportOptions {
  corsOrigin?: string
  peer?: (request: IncomingMessage, rpc: Rpc) => Peer
}

export default defineComponent({
  name: 'rpc-http',
  inject: ['rpc', 'std:server'],
  apply(ctx, { corsOrigin, peer }: HttpTransportOptions = {}) {
    const rpc = ctx.rpc
    const http = createRpcHttpHandler({ corsOrigin, peer: request => peer ? peer(request, rpc) : rpc })
    rpc.transport(http.emit)
    ctx.effect(() => http.close)
    ctx.std.server.use(async (request, response, next) => {
      const path = request.path
      if (path !== '/rpc' && path !== '/rpc/events') return next()
      await http.handle(path, request._req, response._res, request.body ?? undefined)
    })
  },
})

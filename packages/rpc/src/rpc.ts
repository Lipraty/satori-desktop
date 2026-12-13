import { Service, type Context } from 'cordis'
import type { RpcEvents, RpcRoutes } from './index.ts'
import { RpcCall } from './call.ts'
import { localStart } from './evaluate.ts'
import { copyOutput, type RpcTransport } from './wire.ts'

declare module 'cordis' {
  interface Context {
    rpc: Rpc
  }
}

export interface RpcPeer {
  readonly local: boolean
  readonly crossOrigin: boolean
  readonly authenticated: boolean
}

export class RpcError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type RpcAccess = 'local' | 'authenticated'
const localPeer: RpcPeer = Object.freeze({ local: true, crossOrigin: false, authenticated: false })

interface Registration {
  handle: (payload: unknown, signal: AbortSignal, peer: RpcPeer) => unknown
  access?: RpcAccess
  removed: AbortController
}

type Publish = (topic: string, payload: unknown) => void
type Route<K extends string> = K extends keyof RpcRoutes ? RpcRoutes[K] : (payload?: unknown) => unknown
type Result<K extends string> = Awaited<ReturnType<Route<K>>>
type Output<R> = R extends Iterator<unknown, infer T> | AsyncIterator<unknown, infer T> ? Awaited<T> : R
type Progress<R> = R extends Iterator<infer T> | AsyncIterator<infer T> ? Awaited<T> : R
type Handler<K extends string, P> = (
  payload: K extends keyof RpcRoutes ? Parameters<Route<K>>[0] : P,
  signal: AbortSignal,
  peer: RpcPeer,
) => ReturnType<Route<K>> | Result<K> | Generator<Progress<Result<K>>, Output<Result<K>>> | AsyncGenerator<Progress<Result<K>>, Output<Result<K>>>

export class Rpc extends Service {
  private readonly link: RpcTransport
  private readonly handlers = new Map<string, Registration>()
  private readonly transports = new Set<Publish>()

  constructor(ctx: Context, transport?: RpcTransport) {
    super(ctx, 'rpc')
    this.link = transport?.start ? transport : {
      start: localStart(this),
      subscribe: (topic, listener) => this.transport((name, value) => { if (name === topic) listener(copyOutput(value)) }),
    }
  }

  /** Raw dispatch for an evaluation driver, not a second application call. */
  invoke(route: string, payload?: unknown, controller?: AbortController, peer = localPeer): unknown {
    if (typeof route !== 'string') throw new TypeError('Expected an RPC route name.')
    const registration = this.handlers.get(route)
    if (!registration) throw new Error(`Unknown RPC route: ${route}`)
    if (registration.access === 'local' && !peer.local) throw new RpcError(403, 'This operation requires local access.')
    if (registration.access === 'authenticated' && !peer.authenticated) throw new RpcError(403, 'Access is not authorized.')
    if (controller) {
      controller.signal.throwIfAborted()
      registration.removed.signal.addEventListener('abort',
        () => controller.abort(new Error(`RPC route removed: ${route}`)), { once: true, signal: controller.signal })
    }
    return registration.handle(payload, controller?.signal ?? new AbortController().signal, peer)
  }

  call<K extends string>(route: K, ...args: Parameters<Route<K>>) {
    return new RpcCall<Output<Result<K>>, Progress<Result<K>>>(this.link, route, args[0], this.ctx)
  }

  on<K extends string>(topic: K, listener: (payload: K extends keyof RpcEvents ? RpcEvents[K] : unknown) => void) {
    return this.ctx.effect(() => this.link.subscribe(topic, listener as (payload: unknown) => void))
  }

  transport(publish: Publish): () => void {
    return this.ctx.effect(() => {
      this.transports.add(publish)
      return () => { this.transports.delete(publish) }
    })
  }

  private publish(topic: string, payload: unknown) {
    for (const send of this.transports) {
      try { send(topic, payload) } catch (error) { this.ctx.logger.error(error) }
    }
  }

  handle<K extends string, P = unknown>(route: K, handler: Handler<K, P>, access?: RpcAccess): () => void {
    return this.ctx.effect(() => {
      if (this.handlers.has(route)) throw new Error(`RPC route already registered: ${route}`)
      const registration: Registration = { handle: handler as Handler<string, unknown>, access, removed: new AbortController() }
      this.handlers.set(route, registration)
      return () => {
        if (this.handlers.get(route) !== registration) return
        this.handlers.delete(route)
        registration.removed.abort()
      }
    })
  }

  emit<K extends string>(topic: K, payload: K extends keyof RpcEvents ? RpcEvents[K] : unknown): void {
    this.publish(topic, payload)
  }
}

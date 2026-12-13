import { Service, type Context } from 'cordis'
import type { RpcEvents, RpcRoutes } from './index.ts'
import { RpcCall } from './call.ts'
import { localStart } from './evaluate.ts'
import { RpcRouter } from './router.ts'
import type { RpcTransport } from './wire.ts'

declare module 'cordis' {
  interface Context {
    rpc: Rpc
  }
}

type Publish = (topic: string, payload: unknown) => void
type Route<K extends string> = K extends keyof RpcRoutes ? RpcRoutes[K] : (payload?: unknown) => unknown
type Result<K extends string> = Awaited<ReturnType<Route<K>>>
type Output<R> = R extends Iterator<unknown, infer T> | AsyncIterator<unknown, infer T> ? Awaited<T> : R
type Progress<R> = R extends Iterator<infer T> | AsyncIterator<infer T> ? Awaited<T> : R
type Handler<K extends string, P> = (
  payload: K extends keyof RpcRoutes ? Parameters<Route<K>>[0] : P,
  signal: AbortSignal,
) => ReturnType<Route<K>> | Result<K> | Generator<Progress<Result<K>>, Output<Result<K>>> | AsyncGenerator<Progress<Result<K>>, Output<Result<K>>>

export class Rpc extends Service {
  private readonly link: RpcTransport
  private readonly router = new RpcRouter()
  private readonly transports = new Set<Publish>()

  constructor(ctx: Context, transport?: RpcTransport) {
    super(ctx, 'rpc')
    this.link = transport?.start ? transport : {
      start: localStart(this),
      subscribe: (topic, listener) => this.transport((name, value) => { if (name === topic) listener(value) }),
    }
  }

  /** Raw dispatch for an evaluation driver, not a second application call. */
  invoke(route: string, payload?: unknown, controller?: AbortController) {
    return this.router.invoke(route, payload, controller)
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

  handle<K extends string, P = unknown>(route: K, handler: Handler<K, P>): () => void {
    return this.ctx.effect(() => this.router.register({ [route]: handler as (payload: unknown, signal: AbortSignal) => unknown }))
  }

  emit<K extends string>(topic: K, payload: K extends keyof RpcEvents ? RpcEvents[K] : unknown): void {
    this.publish(topic, payload)
  }
}

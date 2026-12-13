import type { Context } from 'cordis'
import { applyDelta } from './delta.ts'
import { isRpcFrame, type RpcFrame, type RpcTransport } from './wire.ts'

interface Listener<T> {
  next: (value: T) => void
  error?: (error: unknown) => void
  complete?: () => void
}

type Status = 'pending' | 'active' | 'completed' | 'failed' | 'cancelled'

function snapshot<T>(value: T): T {
  return value && typeof value === 'object' ? structuredClone(value) : value
}

/** The promise and all observers share one execution, never an iterator per reader. */
export class RpcCall<T, Y = T> implements Promise<T>, AsyncIterable<T | Y> {
  readonly [Symbol.toStringTag] = 'RpcCall'
  private readonly listeners = new Set<Listener<T | Y>>()
  private waiter?: PromiseWithResolvers<T>
  private current?: T | Y
  private empty = false
  private seq = 0
  private state: Status = 'pending'
  private failure?: unknown
  private stop?: () => void
  private release?: () => void

  constructor(transport: Pick<RpcTransport, 'start'>, route: string, payload?: unknown, ctx?: Context) {
    this.release = ctx?.effect(() => () => this.cancel())
    try {
      const stop = transport.start(route, payload, frame => this.receive(frame), error => this.finish('failed', error))
      if (this.done) stop()
      else this.stop = stop
    } catch (error) {
      this.finish('failed', error)
    }
  }

  get status() { return this.state }
  get value() { return snapshot(this.current) }
  get error() { return this.failure }
  private get done() { return this.state !== 'pending' && this.state !== 'active' }

  private receive(frame: RpcFrame) {
    if (this.done) return
    try {
      if (!isRpcFrame(frame)) throw new Error('Invalid RPC frame.')
      if (frame.seq < this.seq) return
      if (frame.seq !== this.seq) throw new Error('RPC response sequence gap.')
      if (frame.type === 'error') return this.finish('failed', new Error(frame.error))
      if (frame.type === 'return') {
        this.empty = !!frame.empty
        return this.finish('completed')
      }
      if (frame.type === 'delta' && !this.seq) throw new Error('RPC delta without a baseline.')
      if (frame.type === 'value') {
        // Electron freezes objects copied across contextBridge. Muon needs a writable replica.
        const value = frame.value as T | Y
        this.current = Object.isFrozen(value) ? snapshot(value) : value
      } else {
        this.current = applyDelta(this.current, frame.delta)
      }
      this.seq++
      this.state = 'active'
      // A listener added from next() receives this value via immediate replay.
      for (const listener of [...this.listeners]) if (this.listeners.has(listener)) this.deliver(listener)
    } catch (error) {
      this.finish('failed', error)
    }
  }

  private deliver(listener: Listener<T | Y>) {
    try {
      listener.next(snapshot(this.current as T | Y))
      return true
    } catch (error) {
      this.detach(listener)
      this.notify(listener, false, error)
      return false
    }
  }

  private notify(listener: Listener<T | Y>, success: boolean, error?: unknown) {
    try {
      if (success) listener.complete?.()
      else listener.error?.(error)
    } catch (cause) { console.error(cause) }
  }

  private finish(status: 'completed' | 'failed' | 'cancelled', error?: unknown) {
    if (this.done) return
    this.state = status
    this.failure = error
    if (status === 'completed') this.waiter?.resolve(this.final())
    else this.waiter?.reject(error)
    for (const listener of this.listeners) this.notify(listener, status === 'completed', error)
    this.listeners.clear()
    this.release?.()
    this.release = undefined
    this.stop?.()
    this.stop = undefined
  }

  cancel() {
    this.finish('cancelled', new DOMException('RPC evaluation cancelled.', 'AbortError'))
  }

  private detach(listener: Listener<T | Y>) {
    if (!this.listeners.delete(listener) || this.listeners.size || this.waiter || this.done) return
    // Promise assimilation may attach a waiter later in the same turn.
    queueMicrotask(() => { if (!this.listeners.size && !this.waiter) this.cancel() })
  }

  observe(next: Listener<T | Y>['next'], error?: Listener<T | Y>['error'], complete?: () => void) {
    const listener = { next, error, complete }
    const done = this.done
    if (!done) this.listeners.add(listener)
    const replayed = !this.seq || this.deliver(listener)
    if (done && replayed) this.notify(listener, this.state === 'completed', this.failure)
    return () => this.detach(listener)
  }

  private final(): T { return this.empty ? undefined as T : snapshot(this.current as T) }

  private result(): Promise<T> {
    if (this.waiter) return this.waiter.promise
    if (this.done) return this.state === 'completed' ? Promise.resolve(this.final()) : Promise.reject(this.failure)
    this.waiter = Promise.withResolvers<T>()
    return this.waiter.promise
  }

  then<A = T, B = never>(resolve?: ((value: T) => A | PromiseLike<A>) | null, reject?: ((reason: unknown) => B | PromiseLike<B>) | null) {
    return this.result().then(resolve, reject)
  }

  catch<A = never>(reject?: ((reason: unknown) => A | PromiseLike<A>) | null) {
    return this.result().catch(reject)
  }

  finally(callback?: (() => void) | null) {
    return this.result().finally(callback)
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<T | Y> {
    type Step = IteratorResult<T | Y>
    const end: Step = { value: undefined, done: true }
    const queue: (T | Y)[] = []
    const reads: PromiseWithResolvers<Step>[] = []
    let closed = false
    let failure: unknown
    function close(error?: unknown) {
      closed = true
      failure = error
      for (const read of reads) error === undefined ? read.resolve(end) : read.reject(error)
      reads.length = 0
    }
    const detach = this.observe(value => {
      const reader = reads.shift()
      if (reader) reader.resolve({ value, done: false })
      else if (queue.length < 64) queue.push(value)
      else {
        queue.length = 0
        close(new Error('RPC observer fell behind.'))
        detach()
      }
    }, close, close)
    return {
      [Symbol.asyncIterator]() { return this },
      async next() {
        if (queue.length) return { value: queue.shift()!, done: false }
        if (failure !== undefined) throw failure
        if (closed) return end
        const read = Promise.withResolvers<Step>()
        reads.push(read)
        return read.promise
      },
      async return() {
        detach()
        queue.length = 0
        close()
        return end
      },
    }
  }
}

export function startCall<T = unknown>(transport: Pick<RpcTransport, 'start'>, route: string, payload?: unknown) {
  return new RpcCall<T>(transport, route, payload)
}

import { createObserver, DeltaState, type Observer } from '@cordisjs/muon'
import { applyDelta } from './delta.ts'
import type { RpcFrame, RpcInvoker, RpcTransport } from './wire.ts'

interface Tracked {
  data: object
  observer: Observer<object>
  version: number
}

const tracked = new WeakMap<object, Tracked>()

/** Write through this proxy. Each yield commits changes since the previous flush. */
export function observable<T extends object>(data: T): T {
  const observer = createObserver(data)
  tracked.set(observer.value, { data, observer, version: 0 })
  return observer.value
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  if (a instanceof ArrayBuffer || b instanceof ArrayBuffer) {
    if (!(a instanceof ArrayBuffer && b instanceof ArrayBuffer) || a.byteLength !== b.byteLength) return false
    const bytes = new Uint8Array(b)
    return new Uint8Array(a).every((byte, i) => bytes[i] === byte)
  }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.hasOwn(b, key) && sameValue(Reflect.get(a, key), Reflect.get(b, key)))
}

// Capture wire values before resuming the producer. A shared proxy flushed by
// another evaluation needs a new baseline, never that evaluation's next delta.
class Output {
  seq = 0
  private previous?: Tracked
  private version = 0
  private snapshot: unknown

  commit(value: unknown, final: boolean): RpcFrame | undefined {
    const current = value && typeof value === 'object' ? tracked.get(value) : undefined
    if (current) {
      const continuous = current === this.previous && this.version === current.version
      const mutation = current.observer.flush()
      if (mutation) current.version++
      this.version = current.version
      if (continuous) {
        if (!mutation) return
        const delta = structuredClone(new DeltaState().dump(mutation))
        return { type: 'delta', seq: this.seq++, delta }
      }
    } else if (final && this.seq && !this.previous && sameValue(this.snapshot, value)) {
      return
    }
    this.previous = current
    const snapshot = structuredClone(current ? current.data : value)
    this.snapshot = current ? undefined : snapshot
    return { type: 'value', seq: this.seq++, value: snapshot }
  }
}

type Producer = Iterator<unknown, unknown> | AsyncIterator<unknown, unknown>
function isProducer(value: unknown): value is Producer {
  return !!value && typeof value === 'object' && 'next' in value && typeof value.next === 'function'
}

function pending(value: unknown): value is PromiseLike<unknown> {
  return !!value && typeof value === 'object' && 'then' in value && typeof value.then === 'function'
}

// Detach from a pending next() even if the producer ignores cancellation. A
// cooperative producer also passes signal to its wait, allowing finally to run.
function interruptible<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const result = Promise.withResolvers<T>()
  const abort = () => result.reject(signal.reason)
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  promise.then(result.resolve, result.reject)
  return result.promise.finally(() => signal.removeEventListener('abort', abort))
}

/** Drive exactly one handler. Transports only correlate, deliver and cancel frames. */
export async function* evaluate(invoker: RpcInvoker, route: string, payload: unknown, controller: AbortController,
  onError?: (error: unknown) => void): AsyncGenerator<RpcFrame> {
  const { signal } = controller
  const output = new Output()
  let iterator: Producer | undefined
  let waiting = false
  let generator = false
  try {
    signal.throwIfAborted()
    let result = invoker.invoke(route, payload, controller)
    if (pending(result)) result = await interruptible(Promise.resolve(result), signal)
    if (isProducer(result)) {
      generator = true
      iterator = result
      for (;;) {
        signal.throwIfAborted()
        const step = iterator.next()
        let item: IteratorResult<unknown, unknown>
        if (step instanceof Promise) {
          waiting = true
          item = await interruptible(step, signal)
          waiting = false
        } else {
          item = step
        }
        signal.throwIfAborted()
        if (item.done) {
          result = item.value
          iterator = undefined
          break
        }
        const value = pending(item.value) ? await interruptible(Promise.resolve(item.value), signal) : item.value
        const frame = output.commit(value, false)
        if (frame) yield frame
      }
    }
    if (pending(result)) result = await interruptible(Promise.resolve(result), signal)
    signal.throwIfAborted()
    const empty = generator && result === undefined
    const final = empty ? undefined : output.commit(result, true)
    if (final) yield final
    yield { type: 'return', seq: output.seq, ...(empty && { empty }) }
  } catch (error) {
    onError?.(error)
    yield { type: 'error', seq: output.seq, error: error instanceof Error ? error.message : String(error) }
  } finally {
    controller.abort()
    if (iterator?.return) {
      const cleanup = iterator.return()
      // Async generators queue return() behind next(). Do not hold the
      // transport open if a producer ignores the abort of its pending step.
      if (waiting) void Promise.resolve(cleanup).catch(() => {})
      else await cleanup
    }
  }
}

/** Final-only clients use the same driver and retain the host's typed failure. */
export async function runCall(invoker: RpcInvoker, route: string, payload: unknown, controller: AbortController): Promise<unknown> {
  let value: unknown
  let failure: unknown
  for await (const frame of evaluate(invoker, route, payload, controller, error => { failure = error })) {
    if (frame.type === 'error') throw failure
    if (frame.type === 'return') return frame.empty ? undefined : value
    value = frame.type === 'value' ? frame.value : applyDelta(value, frame.delta)
  }
}

export function localStart(invoker: RpcInvoker): RpcTransport['start'] {
  return (route, payload, receive, fail) => {
    const controller = new AbortController()
    const frames = evaluate(invoker, route, structuredClone(payload), controller)
    void (async () => {
      for await (const frame of frames) receive(frame)
    })().catch(fail)
    return () => controller.abort()
  }
}

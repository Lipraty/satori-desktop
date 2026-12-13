import type { RpcInvoker } from './wire.ts'

type RouteHandler = (payload: unknown, signal: AbortSignal) => unknown
interface Registration {
  handle: RouteHandler
  active: Set<AbortController>
}

export class RpcRouter implements RpcInvoker {
  private readonly handlers = new Map<string, Registration>()

  register(table: Readonly<Record<string, RouteHandler>>): () => void {
    const entries = Object.entries(table)
    for (const [route] of entries) {
      if (this.handlers.has(route)) throw new Error(`RPC route already registered: ${route}`)
    }
    for (const [route, handle] of entries) this.handlers.set(route, { handle, active: new Set() })

    let active = true
    return () => {
      if (!active) return
      active = false
      for (const [route] of entries) {
        const registration = this.handlers.get(route)!
        this.handlers.delete(route)
        for (const controller of registration.active) controller.abort(new Error(`RPC route removed: ${route}`))
      }
    }
  }

  invoke(route: string, payload?: unknown, controller?: AbortController): unknown {
    if (typeof route !== 'string') throw new TypeError('Expected an RPC route name.')
    const registration = this.handlers.get(route)
    if (!registration) throw new Error(`Unknown RPC route: ${route}`)
    if (controller) {
      controller.signal.throwIfAborted()
      registration.active.add(controller)
      controller.signal.addEventListener('abort', () => registration.active.delete(controller), { once: true })
    }
    const { handle } = registration
    return handle(payload, controller?.signal ?? new AbortController().signal)
  }
}

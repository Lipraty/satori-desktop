type RouteHandler = (payload: unknown) => unknown

export type DesktopRouteTable = Readonly<Record<string, RouteHandler>>

export class DesktopRoutes {
  private readonly handlers = new Map<string, RouteHandler>()

  register(table: DesktopRouteTable): () => void {
    const entries = Object.entries(table)
    for (const [route] of entries) {
      if (this.handlers.has(route))
        throw new Error(`Desktop IPC route already registered: ${route}`)
    }
    for (const [route, handler] of entries)
      this.handlers.set(route, handler)

    let active = true
    return () => {
      if (!active)
        return
      active = false
      for (const [route] of entries)
        this.handlers.delete(route)
    }
  }

  call(route: unknown, payload: unknown): unknown {
    if (typeof route !== 'string')
      throw new TypeError('Expected a desktop IPC route name.')
    const handler = this.handlers.get(route)
    if (!handler)
      throw new Error(`Unknown desktop IPC route: ${route}`)
    return handler(payload)
  }
}

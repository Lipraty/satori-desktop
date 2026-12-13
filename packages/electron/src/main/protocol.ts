import { Service, type Context } from 'cordis'
import { net, protocol, type Protocol } from 'electron'

declare module 'cordis' {
  interface Context {
    'electron:protocol': ElectronProtocol
  }
}

export class ElectronProtocol extends Service {
  static inject = ['electron:app']
  private readonly managed = new Set<string>()

  constructor(ctx: Context) {
    super(ctx, 'electron:protocol')
  }

  fetch(url: string, init?: RequestInit) {
    return net.fetch(url, init)
  }

  isManaged(scheme: string): boolean {
    return this.managed.has(scheme)
  }

  handle(scheme: string, handler: Parameters<Protocol['handle']>[1]): () => void {
    return this.ctx.effect(() => {
      if (protocol.isProtocolHandled(scheme))
        throw new Error(`Electron protocol already handled: ${scheme}`)
      protocol.handle(scheme, handler)
      this.managed.add(scheme)
      return () => {
        this.managed.delete(scheme)
        protocol.unhandle(scheme)
      }
    })
  }
}

import { Context, Service, type Namespace } from 'cordis'
import { app } from 'electron'

declare module 'cordis' {
  interface Context {
    electron: Namespace<this, 'electron'>
    'electron:app': ElectronApp
  }
}

export class ElectronApp extends Service {
  isQuitting = false

  constructor(ctx: Context) {
    super(ctx, 'electron:app')
    ctx.reflect.namespace('electron')
  }

  [Service.init]() {
    this.on('before-quit', event => {
      event.preventDefault()
      if (this.isQuitting) return
      this.isQuitting = true
      void this.ctx[Context.root].fiber.dispose().then(() => app.quit(), error => {
        console.error('Could not stop Cordis:', error)
        app.exit(1)
      })
    })
    return app.whenReady()
  }

  get userData() { return app.getPath('userData') }

  on(name: 'before-quit', listener: (event: Electron.Event) => void): () => void
  on(name: 'activate' | 'second-instance' | 'window-all-closed', listener: () => void): () => void
  on(name: string, listener: (event: Electron.Event) => void) {
    const events: NodeJS.EventEmitter = app
    return this.ctx.effect(() => {
      events.on(name, listener)
      return () => { events.off(name, listener) }
    })
  }
}

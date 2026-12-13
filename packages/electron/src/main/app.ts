import { Service, type Context, type Namespace } from 'cordis'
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
    this.on('before-quit', () => { this.isQuitting = true })
    return app.whenReady()
  }

  get userData() { return app.getPath('userData') }

  quit(): void {
    app.quit()
  }

  exit(code: number): void {
    app.exit(code)
  }

  on(name: 'activate' | 'before-quit' | 'second-instance' | 'window-all-closed', listener: () => void) {
    const events: NodeJS.EventEmitter = app
    return this.ctx.effect(() => {
      events.on(name, listener)
      return () => { events.off(name, listener) }
    })
  }
}

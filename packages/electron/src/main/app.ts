import { join } from 'node:path'
import { Service, type Context, type Namespace } from 'cordis'
import { app, type Event } from 'electron'

declare module 'cordis' {
  interface Context {
    electron: Namespace<this, 'electron'>
    'electron:app': ElectronApp
  }
}

export interface ElectronAppPaths {
  readonly userData: string
  readonly sessionData: string
  readonly cache: string
  readonly logs: string
  readonly temp: string
  readonly downloads: string
}

export class ElectronApp extends Service {
  private quitting = false

  constructor(ctx: Context) {
    super(ctx, 'electron:app')
    ctx.reflect.namespace('electron')
  }

  async [Service.init]() {
    this.onBeforeQuit(() => { this.quitting = true })
    await app.whenReady()
  }

  get paths(): ElectronAppPaths {
    const sessionData = app.getPath('sessionData')
    return {
      userData: app.getPath('userData'),
      sessionData,
      cache: join(sessionData, 'Cache'),
      logs: app.getPath('logs'),
      temp: app.getPath('temp'),
      downloads: app.getPath('downloads'),
    }
  }

  get isQuitting(): boolean {
    return this.quitting
  }

  quit(): void {
    app.quit()
  }

  exit(code: number): void {
    app.exit(code)
  }

  onActivate(listener: (event: Event, hasVisibleWindows: boolean) => void): () => void {
    return this.ctx.effect(() => {
      app.on('activate', listener)
      return () => { app.off('activate', listener) }
    })
  }

  onBeforeQuit(listener: (event: Event) => void): () => void {
    return this.ctx.effect(() => {
      app.on('before-quit', listener)
      return () => { app.off('before-quit', listener) }
    })
  }

  onSecondInstance(listener: () => void): () => void {
    return this.ctx.effect(() => {
      app.on('second-instance', listener)
      return () => { app.off('second-instance', listener) }
    })
  }

  onWindowAllClosed(listener: () => void): () => void {
    return this.ctx.effect(() => {
      app.on('window-all-closed', listener)
      return () => { app.off('window-all-closed', listener) }
    })
  }
}

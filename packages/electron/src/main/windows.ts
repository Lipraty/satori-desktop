import { Service, type Context } from 'cordis'
import { BrowserWindow, webContents, type BrowserWindowConstructorOptions, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents, type WebFrameMain } from 'electron'
import { matchesTargetDocument } from './target-document.ts'

declare module 'cordis' {
  interface Context {
    'electron:windows': ElectronWindows
  }
}

export interface ElectronWindowOptions extends Pick<BrowserWindowConstructorOptions, 'width' | 'height' | 'minWidth' | 'minHeight' | 'show' | 'title' | 'backgroundColor'> {
  url: string | URL
  preload: string
}

interface OwnedWindow {
  window: BrowserWindow
  target: URL
}

export class ElectronWindows extends Service {
  static inject = ['electron:app', 'electron:protocol']
  private readonly owned = new Map<number, OwnedWindow>()

  constructor(ctx: Context) {
    super(ctx, 'electron:windows')
  }

  open({ url, preload, width, height, minWidth, minHeight, show, title, backgroundColor }: ElectronWindowOptions): BrowserWindow {
    const target = new URL(url)
    if (!['file:', 'http:', 'https:'].includes(target.protocol)
      && !(target.hostname && this.ctx.electron.protocol.isManaged(target.protocol.slice(0, -1))))
      throw new TypeError('Electron windows require a file, HTTP, HTTPS, or app-managed protocol document.')

    let window!: BrowserWindow
    const dispose = this.ctx.effect(() => {
      window = new BrowserWindow({
        width, height, minWidth, minHeight, show, title, backgroundColor,
        titleBarStyle: 'hidden',
        ...(process.platform === 'darwin'
          ? { trafficLightPosition: { x: 12, y: 14 } }
          : { titleBarOverlay: { height: 44 } }),
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, preload },
      })
      const id = window.id
      const contents = window.webContents
      const onClosed = () => { void dispose() }
      this.owned.set(id, { window, target })
      window.once('closed', onClosed)
      contents.on('will-navigate', (event) => {
        if (!matchesTargetDocument(target, event.url))
          event.preventDefault()
      })
      contents.on('will-redirect', (event) => {
        if (event.isMainFrame && !matchesTargetDocument(target, event.url))
          event.preventDefault()
      })
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      void window.loadURL(target.href).catch((error: unknown) => {
        if (!window.isDestroyed())
          this.ctx.logger.error('Failed to load Electron window %d: %o', id, error)
      })
      return () => {
        this.owned.delete(id)
        window.off('closed', onClosed)
        if (!window.isDestroyed())
          window.destroy()
      }
    })
    return window
  }

  get(id: number): BrowserWindow | undefined {
    return this.owned.get(id)?.window
  }

  list(): BrowserWindow[] {
    return Array.from(this.owned.values(), ({ window }) => window)
  }

  private findOwner(contents: WebContents): OwnedWindow | undefined {
    if (contents.isDestroyed())
      return
    const window = BrowserWindow.fromWebContents(contents)
    return window ? this.owned.get(window.id) : undefined
  }

  isOwnedWebContents(contents: WebContents): boolean {
    return this.findOwner(contents) !== undefined
  }

  isOwnedFrame(event: IpcMainEvent | IpcMainInvokeEvent): boolean
  isOwnedFrame(frame: WebFrameMain): boolean
  isOwnedFrame(source: IpcMainEvent | IpcMainInvokeEvent | WebFrameMain): boolean {
    const isEvent = 'senderFrame' in source
    const frame = isEvent ? source.senderFrame : source
    if (!frame || frame.isDestroyed())
      return false
    const contents = isEvent ? source.sender : webContents.fromFrame(frame)
    if (!contents)
      return false
    const owner = this.findOwner(contents)
    return !!owner && frame === contents.mainFrame && matchesTargetDocument(owner.target, frame.url)
  }
}

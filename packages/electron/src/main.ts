import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, type Event as ElectronEvent, type IpcMainInvokeEvent } from 'electron'
import { defineComponent, type Context, type Namespace } from 'cordis'

import { DESKTOP_CALL_CHANNEL, NATIVE_PICK_FILE_ROUTE } from './contract.js'
import { DesktopRoutes, type DesktopRouteTable } from './routes.js'

export interface ElectronMainConfig {
  rendererFile: string
  preloadFile: string
  devServerUrl?: string
}

export interface DesktopIpc {
  register(table: DesktopRouteTable): () => void
}

export interface DesktopWindows {
  open(): void
}

declare module 'cordis' {
  interface Context {
    desktop: Namespace<this, 'desktop'>
    'desktop:ipc': DesktopIpc
    'desktop:windows': DesktopWindows
  }
}

interface TargetDocument {
  origin: string
  pathname: string
  protocol: string
  search: string
}

function normalizePathname(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
}

function makeTargetDocument(config: ElectronMainConfig): TargetDocument {
  const url = config.devServerUrl
    ? new URL(config.devServerUrl)
    : pathToFileURL(resolve(config.rendererFile))
  return {
    origin: url.origin,
    pathname: normalizePathname(url.pathname),
    protocol: url.protocol,
    search: url.search,
  }
}

function matchesTargetDocument(target: TargetDocument, source: string): boolean {
  let url: URL
  try {
    url = new URL(source)
  } catch {
    return false
  }
  return url.protocol === target.protocol
    && url.origin === target.origin
    && normalizePathname(url.pathname) === target.pathname
    && url.search === target.search
}

const ElectronMain = defineComponent({
  name: 'sad:electron-main',
  async apply(ctx: Context, config: ElectronMainConfig) {
    const target = makeTargetDocument(config)
    await app.whenReady()

    let mainWindow: BrowserWindow | null = null
    let opened = false

    function isOwnedFrame(event: IpcMainInvokeEvent): boolean {
      const window = mainWindow
      const frame = event.senderFrame
      return !!window && !window.isDestroyed() && !!frame
        && event.sender === window.webContents
        && frame === window.webContents.mainFrame
        && matchesTargetDocument(target, frame.url)
    }

    const routes = new DesktopRoutes()
    ctx.effect(() => {
      ipcMain.handle(DESKTOP_CALL_CHANNEL, (event, route: unknown, payload: unknown) => {
        if (!isOwnedFrame(event))
          throw new Error('Rejected desktop IPC invocation from an untrusted frame.')
        return routes.call(route, payload)
      })
      return () => ipcMain.removeHandler(DESKTOP_CALL_CHANNEL)
    })

    function open(): void {
      opened = true
      if (mainWindow)
        return

      const window = new BrowserWindow({
        width: 900,
        height: 620,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          preload: config.preloadFile,
        },
      })
      mainWindow = window
      window.once('closed', () => { mainWindow = null })
      window.webContents.on('will-navigate', (event: ElectronEvent, url) => {
        if (!matchesTargetDocument(target, url))
          event.preventDefault()
      })
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

      const load = config.devServerUrl
        ? window.loadURL(config.devServerUrl)
        : window.loadFile(config.rendererFile)
      void load.catch((error: unknown) => ctx.logger.error('Failed to load the SAD window: %o', error))
    }

    ctx.reflect.namespace('desktop')
    ctx.provide('desktop:ipc', { register: table => routes.register(table) })
    ctx.provide('desktop:windows', { open })

    ctx.effect(() => {
      const onActivate = () => { if (opened) open() }
      const onAllWindowsClosed = () => { if (process.platform !== 'darwin') app.quit() }
      app.on('activate', onActivate)
      app.on('window-all-closed', onAllWindowsClosed)
      return () => {
        app.removeListener('activate', onActivate)
        app.removeListener('window-all-closed', onAllWindowsClosed)
        mainWindow?.destroy()
      }
    })

    ctx.effect(() => routes.register({
      async [NATIVE_PICK_FILE_ROUTE]() {
        // The IPC handler has already verified this frame owns the window.
        const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openFile'] })
        return result.canceled ? null : (result.filePaths[0] ?? null)
      },
    }))
  },
})

export default ElectronMain

import { Service, type Context } from 'cordis'
import { ipcMain, MessageChannelMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebFrameMain } from 'electron'
import type { ElectronIpcEvents, ElectronIpcRoutes } from '../index.ts'

declare module 'cordis' {
  interface Context {
    'electron:ipc': ElectronIpc
  }
}

export class ElectronIpc extends Service {
  static inject = ['electron:windows']

  constructor(ctx: Context) {
    super(ctx, 'electron:ipc')
  }

  connectPort(frame: WebFrameMain, channel: string) {
    if (!this.ctx.electron.windows.isOwnedFrame(frame))
      throw new Error('Cannot transfer an Electron message port to an untrusted frame.')
    const { port1, port2 } = new MessageChannelMain()
    try {
      frame.postMessage(channel, null, [port2])
      return port1
    } catch (error) {
      port1.close()
      port2.close()
      throw error
    }
  }

  handle<K extends string & keyof ElectronIpcRoutes>(
    route: K,
    handler: (event: IpcMainInvokeEvent, ...args: Parameters<ElectronIpcRoutes[K]>) => ReturnType<ElectronIpcRoutes[K]> | Promise<Awaited<ReturnType<ElectronIpcRoutes[K]>>>,
  ): () => void {
    return this.ctx.effect(() => {
      ipcMain.handle(route, (event, ...args: Parameters<ElectronIpcRoutes[K]>) => {
        if (!this.ctx.electron.windows.isOwnedFrame(event))
          throw new Error('Rejected Electron IPC invocation from an untrusted frame.')
        return handler(event, ...args)
      })
      return () => { ipcMain.removeHandler(route) }
    })
  }

  on<K extends string & keyof ElectronIpcEvents>(
    channel: K,
    listener: (event: IpcMainEvent, ...args: ElectronIpcEvents[K]) => void,
  ): () => void {
    return this.ctx.effect(() => {
      const receive = (event: IpcMainEvent, ...args: ElectronIpcEvents[K]) => {
        if (this.ctx.electron.windows.isOwnedFrame(event))
          listener(event, ...args)
      }
      ipcMain.on(channel, receive)
      return () => { ipcMain.off(channel, receive) }
    })
  }
}

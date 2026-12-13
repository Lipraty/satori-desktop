import type { ElectronIpcEvents, ElectronIpcRoutes } from '@satoriapp/electron'
import { createPortRpcClient } from '@satoriapp/rpc-ipc'
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { DESKTOP_CONNECT_CHANNEL, DESKTOP_NATIVE_CHANNEL, DESKTOP_OPEN_EXTERNAL_CHANNEL, DESKTOP_PORT_CHANNEL, type DesktopBridge } from '../shared/contract.ts'

function invokeElectronRoute<K extends string & keyof ElectronIpcRoutes>(
  route: K,
  ...args: Parameters<ElectronIpcRoutes[K]>
): Promise<Awaited<ReturnType<ElectronIpcRoutes[K]>>> {
  return ipcRenderer.invoke(route, ...args)
}

function sendElectronEvent<K extends string & keyof ElectronIpcEvents>(channel: K, ...args: ElectronIpcEvents[K]): void {
  ipcRenderer.send(channel, ...args)
}

const rpc = createPortRpcClient()
const bridge: DesktopBridge = Object.freeze({
  start: rpc.start,
  subscribe: rpc.subscribe,
  onDisconnect: rpc.onDisconnect,
  pickFile: () => invokeElectronRoute(DESKTOP_NATIVE_CHANNEL),
  openExternal: (url: string) => invokeElectronRoute(DESKTOP_OPEN_EXTERNAL_CHANNEL, url),
})
const receive = (event: IpcRendererEvent) => rpc.attach(event.ports[0])
ipcRenderer.once(DESKTOP_PORT_CHANNEL, receive)
window.addEventListener('pagehide', () => {
  ipcRenderer.off(DESKTOP_PORT_CHANNEL, receive)
  rpc.close()
}, { once: true })
contextBridge.exposeInMainWorld('sadDesktop', bridge)
sendElectronEvent(DESKTOP_CONNECT_CHANNEL)

import { createPortRpcClient } from '@satoriapp/rpc-ipc'
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { DESKTOP_CONNECT_CHANNEL, DESKTOP_PORT_CHANNEL } from '../../shared/ipc.ts'

const rpc = createPortRpcClient()
const bridge = Object.freeze({
  start: rpc.start,
  subscribe: rpc.subscribe,
  onDisconnect: rpc.onDisconnect,
})
const receive = (event: IpcRendererEvent) => rpc.attach(event.ports[0])
ipcRenderer.once(DESKTOP_PORT_CHANNEL, receive)
window.addEventListener('pagehide', () => {
  ipcRenderer.off(DESKTOP_PORT_CHANNEL, receive)
  rpc.close()
}, { once: true })
contextBridge.exposeInMainWorld('sadDesktop', bridge)
void ipcRenderer.invoke(DESKTOP_CONNECT_CHANNEL).catch(error => {
  ipcRenderer.off(DESKTOP_PORT_CHANNEL, receive)
  rpc.close(error)
})

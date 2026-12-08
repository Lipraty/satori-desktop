import { contextBridge, ipcRenderer } from 'electron'

import { DESKTOP_CALL_CHANNEL, type DesktopBridge } from './contract.js'

export function exposeDesktopBridge(): void {
  const bridge: DesktopBridge = {
    call: (route, payload) => ipcRenderer.invoke(DESKTOP_CALL_CHANNEL, route, payload),
  }
  contextBridge.exposeInMainWorld('sadDesktop', bridge)
}

import type {} from '@satoriapp/electron'

export const DESKTOP_CONNECT_CHANNEL = 'satori:desktop-connect'
export const DESKTOP_PORT_CHANNEL = 'satori:desktop-port'

declare module '@satoriapp/electron' {
  interface ElectronIpcRoutes {
    [DESKTOP_CONNECT_CHANNEL](): void
  }
}

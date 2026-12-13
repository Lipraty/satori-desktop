import type {} from '@satoriapp/electron'
import type { RpcTransport } from '@satoriapp/rpc'

export interface DesktopBridge extends Readonly<RpcTransport> {
  readonly pickFile: () => Promise<string | null>
  readonly openExternal: (url: string) => Promise<void>
}

export const DESKTOP_NATIVE_CHANNEL = 'satori:desktop-native'
export const DESKTOP_CONNECT_CHANNEL = 'satori:desktop-connect'
export const DESKTOP_PORT_CHANNEL = 'satori:desktop-port'
export const DESKTOP_OPEN_EXTERNAL_CHANNEL = 'satori:desktop-open-external'

declare module '@satoriapp/electron' {
  interface ElectronIpcRoutes {
    [DESKTOP_NATIVE_CHANNEL](): string | null
    [DESKTOP_OPEN_EXTERNAL_CHANNEL](url: string): void
  }

  interface ElectronIpcEvents {
    [DESKTOP_CONNECT_CHANNEL]: []
  }
}

import type { RpcTransport } from '@satoriapp/rpc'
import type { SadSlot } from './composables/context.ts'
import type {} from './composables/contributions.ts'
import type {} from '../shared/protocol.ts'

export { SadSlot, ScopedComponent, provideContext, useContext, useElements, useNavigation, useSlotContributions } from './composables/context.ts'
export { PageOutlet, useActivePage, usePages } from './composables/pages.ts'
export { FluentIcon } from './shell/icons.ts'
export { brandAccents, colorModes, useTheme } from './composables/theme.ts'
export { useRpc, type RpcStatus } from './composables/rpc.ts'
export type { ElementContribution, PageContribution, PageRegistration, SlotContribution, SlotRegistration, VueComponent } from './composables/context.ts'
export type { ComponentRegistry } from './composables/contributions.ts'

export interface NativeService {
  pickFile(): Promise<string | null>
  openExternal(url: string): Promise<void>
}

export interface DesktopBridge extends Readonly<RpcTransport>, NativeService {}

declare global {
  interface Window {
    sadDesktop?: DesktopBridge
  }
}

declare module 'cordis' {
  interface Context {
    mediaBase: string
    native: NativeService
  }
}

declare module 'vue' {
  interface GlobalComponents {
    SadSlot: typeof SadSlot
  }
}

import type { RpcTransport } from '@satoriapp/rpc'
import type { SadSlot } from './composables/context.ts'
import type {} from './composables/contributions.ts'
import type {} from '../shared/protocol.ts'

export { SadSlot, ScopedComponent, provideContext, useContext, useElements, useNavigation, useSlotContributions } from './composables/context.ts'
export { PageOutlet, useActivePage, usePages } from './composables/pages.ts'
export { FluentIcon } from './icons.ts'
export { brandAccents, colorModes, useTheme } from './composables/theme.ts'
export { useRpc, type RpcStatus } from './composables/rpc.ts'
export type { ElementContribution, PageContribution, PageRegistration, SlotContribution, SlotRegistration, VueComponent } from './composables/context.ts'
export type { ComponentRegistry } from './composables/contributions.ts'

declare global {
  interface Window {
    sadDesktop?: Readonly<RpcTransport>
  }
}

declare module 'cordis' {
  interface Context {
    mediaBase: string
  }
}

declare module 'vue' {
  interface GlobalComponents {
    SadSlot: typeof SadSlot
  }
}

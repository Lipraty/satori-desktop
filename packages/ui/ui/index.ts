import type { RpcTransport } from '@satoriapp/rpc'
import type { SadSlot } from './composables/context.ts'
import type {} from './composables/contributions.ts'
import type {} from '../shared/protocol.ts'

export { SadSlot, ScopedComponent, provideContext, useContext, useElements, useNavigation, useSlotContributions } from './composables/context.ts'
export { PageOutlet, useActivePage, usePages } from './composables/pages.ts'
export { Alert, AlertDescription } from './components/ui/alert'
export { Avatar, AvatarFallback, AvatarImage } from './components/ui/avatar'
export { Badge } from './components/ui/badge'
export { Button } from './components/ui/button'
export * from './components/ui/card'
export * from './components/ui/context-menu'
export * from './components/ui/dialog'
export * from './components/ui/dropdown-menu'
export { Input } from './components/ui/input'
export { NativeSelect, NativeSelectOption } from './components/ui/native-select'
export * from './components/ui/popover'
export * from './components/ui/radio-group'
export { Slider } from './components/ui/slider'
export { Switch } from './components/ui/switch'
export { Tabs, TabsContent, TabsList, TabsTrigger } from './components/ui/tabs'
export { Textarea } from './components/ui/textarea'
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

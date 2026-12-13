import type {} from '@satoriapp/rpc'
import type { ConfigMutationResult, ConfigTreeSnapshot, ConfigUpdateParams } from '@satoriapp/config'

export interface NetworkLogin {
  readonly adapter_id?: string
  readonly adapter_label?: string
  readonly sn: number
  readonly platform: string
  readonly status: number
  readonly features: readonly string[]
  readonly user?: { readonly id: string, readonly name?: string, readonly avatar?: string }
}

declare module '@satoriapp/rpc' {
  interface RpcRoutes {
    'adapter.logins': (params?: { watch?: boolean }) => Promise<NetworkLogin[]>
    'network.snapshot': (params?: { watch?: boolean }) => Promise<ConfigTreeSnapshot>
    'network.update': (params: Pick<ConfigUpdateParams, 'id' | 'disabled' | 'config'>) => Promise<ConfigMutationResult>
    'network.create': (params: { id: string }) => Promise<ConfigMutationResult>
    'network.remove': (params: { id: string }) => Promise<ConfigMutationResult>
    'network.qr': (params: { id: string, sn: number }) => Promise<{ dataUrl: string }>
    'network.qr.refresh': (params: { id: string, sn: number }) => Promise<void>
  }
}

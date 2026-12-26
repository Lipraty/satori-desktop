import type {} from '@satoriapp/rpc'
import type { MediaUsage } from '@satoriapp/storage'
import type {} from 'schemastery'

export interface NetworkLogin {
  readonly native?: boolean
  readonly adapter_id?: string
  readonly sn: number
  readonly platform: string
  readonly status: number
  readonly user?: { readonly id: string, readonly name?: string, readonly avatar?: string }
}

export type StorageStep = 'windows' | 'media'
export type StorageAction = StorageStep | 'all'
export type StorageResult = Partial<Record<StorageStep, 'ok' | 'failed' | 'unavailable'>>

declare module '@satoriapp/rpc' {
  interface RpcRoutes {
    'config.snapshot': (params?: { watch?: boolean }) => Promise<ConfigTreeSnapshot>
    'config.create': (params: ConfigCreateParams) => Promise<ConfigMutationResult>
    'config.update': (params: ConfigUpdateParams & { base: string }) => Promise<ConfigMutationResult>
    'config.remove': (params: { id: string }) => Promise<ConfigMutationResult>
    'config.reload': (params: { id: string }) => Promise<ConfigMutationResult>
    'config.mediaUsage': () => Promise<MediaUsage | null>
    'config.storage': (params: { action: StorageAction }) => Promise<StorageResult>
    'adapter.logins': (params?: { watch?: boolean }) => Promise<NetworkLogin[]>
    'network.snapshot': (params?: { watch?: boolean }) => Promise<NetworkSnapshot>
    'network.update': (params: Pick<ConfigUpdateParams, 'id' | 'disabled' | 'config'>) => Promise<ConfigMutationResult>
    'network.create': (params: { id: string }) => Promise<ConfigMutationResult>
    'network.remove': (params: { id: string }) => Promise<ConfigMutationResult>
    'network.qr': (params: { id: string, sn: number }) => Promise<{ dataUrl: string }>
    'network.qr.refresh': (params: { id: string, sn: number }) => Promise<void>
  }
}

export type ConfigEntryState = 'active' | 'pending' | 'loading' | 'failed' | 'stopped'

export interface ConfigServiceInfo {
  readonly available: boolean
  readonly provider?: string
}

export interface CatalogPlugin {
  readonly name: string
  readonly label?: string
  readonly adapter?: boolean
  readonly isGroup: boolean
  readonly provides: readonly string[]
}

export interface ConfigSchemaNode {
  readonly type: string
  readonly meta: Schemastery.Meta
  readonly value?: unknown
  readonly inner?: number
  readonly sKey?: number
  readonly list?: readonly number[]
  readonly dict?: Readonly<Record<string, number>>
}

export interface ConfigSchema {
  readonly uid: number
  readonly refs: Readonly<Record<number, ConfigSchemaNode>>
}

export interface ConfigTreeEntry {
  readonly id: string
  readonly base: string
  readonly parent: string | null
  readonly name: string
  readonly label?: string
  readonly adapter?: boolean
  readonly isGroup: boolean
  readonly disabled: boolean
  readonly conditional?: boolean
  readonly state: ConfigEntryState
  readonly error?: string
  readonly inject: {
    readonly services: Readonly<Record<string, ConfigServiceInfo>>
    readonly missing: readonly string[]
  }
  readonly provides: readonly string[]
  readonly isolate: Readonly<Record<string, boolean | string>>
  readonly schema?: ConfigSchema
  readonly config?: Readonly<Record<string, unknown>>
}

export interface ConfigTreeSnapshot {
  readonly saveError?: string
  readonly entries: readonly ConfigTreeEntry[]
  readonly catalog: readonly CatalogPlugin[]
  readonly services: Readonly<Record<string, ConfigServiceInfo>>
}

export interface NetworkSnapshot extends Omit<ConfigTreeSnapshot, 'entries'> {
  readonly entries: readonly (Omit<ConfigTreeEntry, 'base'> & {
    readonly permissions: { readonly toggle: boolean, readonly remove: boolean, readonly qr: boolean }
    /** Current runtime login serials, only for instances with QR access. */
    readonly login_sns?: readonly number[]
  })[]
}

export interface ConfigCreateParams {
  name: string
  parent?: string
  id?: string
  disabled?: boolean
  config?: Record<string, unknown>
}

export interface ConfigUpdateParams {
  id: string
  disabled?: boolean
  config?: Record<string, unknown>
  inject?: Record<string, unknown>
  isolate?: Record<string, boolean | string>
  intercept?: Record<string, unknown>
}

export interface ConfigFailure {
  readonly ok: false
  readonly error: { readonly kind: 'field' | 'save' | 'entry' | 'reload-required', readonly message: string, readonly path?: readonly string[] }
}

export type ConfigMutationResult = { readonly ok: true } | ConfigFailure

// An omitted or blank secret keeps its existing value. Null explicitly clears it.
type MaskedSecret = { readonly $secret: 'keep', readonly index?: number }
export const maskedSecret: MaskedSecret = Object.freeze({ $secret: 'keep' })

export function isMaskedSecret(value: unknown): value is MaskedSecret {
  return !!value && typeof value === 'object' && Object.hasOwn(value, '$secret')
    && (value as MaskedSecret).$secret === maskedSecret.$secret
}

import type {} from '@satoriapp/rpc'
import type {} from 'schemastery'

declare module '@satoriapp/rpc' {
  interface RpcRoutes {
    'config.snapshot': (params?: { watch?: boolean }) => Promise<ConfigTreeSnapshot>
    'config.create': (params: ConfigCreateParams) => Promise<ConfigMutationResult>
    'config.update': (params: ConfigUpdateParams) => Promise<ConfigMutationResult>
    'config.remove': (params: { id: string }) => Promise<ConfigMutationResult>
    'config.reload': (params: { id: string }) => Promise<ConfigMutationResult>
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
  readonly inject: readonly string[]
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
  readonly parent: string | null
  readonly name: string
  readonly label?: string
  readonly adapter?: boolean
  readonly isGroup: boolean
  readonly disabled: boolean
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
  readonly entries: readonly ConfigTreeEntry[]
  readonly catalog: readonly CatalogPlugin[]
  readonly services: Readonly<Record<string, ConfigServiceInfo>>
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

export type ConfigMutationResult = {
  readonly ok: true
  readonly snapshot: ConfigTreeSnapshot
} | {
  readonly ok: false
  readonly error: { readonly kind: 'field' | 'save' | 'entry', readonly message: string, readonly path?: readonly string[] }
}

// An omitted or blank secret keeps its existing value. Null explicitly clears it.
type MaskedSecret = { readonly $secret: 'keep', readonly index?: number }
export const maskedSecret: MaskedSecret = Object.freeze({ $secret: 'keep' })

export function isMaskedSecret(value: unknown): value is MaskedSecret {
  return !!value && typeof value === 'object' && Object.hasOwn(value, '$secret')
    && (value as MaskedSecret).$secret === maskedSecret.$secret
}

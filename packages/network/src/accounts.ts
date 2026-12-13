import type {} from './account-qr.ts'
import type { CatalogPlugin, ConfigMutationResult, ConfigSchema, ConfigSchemaNode, ConfigTreeEntry, ConfigTreeSnapshot } from '@satoriapp/config'
import type { Context } from 'cordis'

type Scalar = string | number | boolean | null

interface AdapterPermission {
  name: string
  fields?: readonly string[]
  toggle?: boolean
  create?: Readonly<Record<string, Scalar>>
  remove?: boolean
  qr?: boolean
}

export type AdapterPermissions = Readonly<Record<string, AdapterPermission>>

export class AccountError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function scalar(value: unknown): value is Scalar {
  return value === null || typeof value === 'string' || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value))
}

function safeField(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][\w-]*$/.test(value) && value !== 'constructor' && value !== 'prototype'
}

function keepSecret(value: unknown) {
  return record(value) && value.$secret === 'keep' && Object.keys(value).length === 1
}

function filterSchema(schema: ConfigSchema | undefined, fields: ReadonlySet<string>) {
  if (!schema || !fields.size) return undefined
  const refs: Record<number, ConfigSchemaNode> = {}
  const dict: Record<string, number> = {}
  const seen = new Set<number>()
  function add(id: number) {
    if (seen.has(id)) return
    seen.add(id)
    const node = schema!.refs[id]
    if (node.type === 'intersect') node.list?.forEach(add)
    if (node.type !== 'object') return
    for (const [field, child] of Object.entries(node.dict ?? {})) {
      if (!fields.has(field)) continue
      const { type, meta: { role, required, description, min, max, step } } = schema!.refs[child]
      if (type !== 'string' && type !== 'number' && type !== 'boolean') continue
      dict[field] = child
      refs[child] = { type, meta: { role, required, description, min, max, step } }
    }
  }
  add(schema.uid)
  if (!Object.keys(dict).length) return undefined
  refs[schema.uid] = { type: 'object', meta: {}, dict }
  return { uid: schema.uid, refs }
}

export function createRemoteAccounts(ctx: Context, adapters: AdapterPermissions) {
  if (!record(adapters)) throw new Error('Expected adapter permissions.')
  const rules = new Map(Object.entries(adapters).map(([id, rule]) => {
    if (!id || !record(rule) || typeof rule.name !== 'string' || !rule.name
      || (rule.fields !== undefined && (!Array.isArray(rule.fields) || !rule.fields.every(safeField)))
      || ['toggle', 'remove', 'qr'].some(key => rule[key] !== undefined && typeof rule[key] !== 'boolean')
      || (rule.create !== undefined && (!record(rule.create)
        || !Object.entries(rule.create).every(([key, value]) => safeField(key) && scalar(value)))))
      throw new Error('Invalid remote account adapter permission.')
    return [id, { ...rule, create: rule.create && { ...rule.create }, fields: new Set(rule.fields) }] as const
  }))

  function project(snapshot: ConfigTreeSnapshot, qr: boolean) {
    const entries: (ConfigTreeEntry & { permissions: { toggle: boolean, remove: boolean, qr: boolean } })[] = []
    for (const { id, name, adapter, disabled, label, state, config, schema } of snapshot.entries) {
      const rule = rules.get(id)
      if (!adapter || rule?.name !== name) continue
      const grantedSchema = filterSchema(schema, rule.fields)
      const fields = grantedSchema?.refs[grantedSchema.uid].dict
      const grantedConfig = config && fields && Object.fromEntries(Object.entries(config).filter(([key, value]) =>
        Object.hasOwn(fields, key) && (scalar(value) || keepSecret(value))))
      entries.push({ id, name, adapter, disabled, label, state, parent: null, isGroup: false,
        inject: { services: {}, missing: [] }, provides: [], isolate: {}, schema: grantedSchema, config: grantedConfig,
        permissions: { toggle: rule.toggle === true, remove: rule.remove === true, qr: qr && rule.qr === true },
      })
    }
    const catalog: (CatalogPlugin & { accountId: string })[] = []
    for (const [id, rule] of rules) {
      if (!rule.create || snapshot.entries.some(entry => entry.id === id)) continue
      const plugin = snapshot.catalog.find(plugin => plugin.adapter && plugin.name === rule.name)
      if (plugin) catalog.push({ accountId: id, name: plugin.name, label: plugin.label, adapter: true,
        isGroup: false, provides: [], inject: [] })
    }
    return { entries, catalog, services: {} }
  }

  function projectMutation(result: ConfigMutationResult, qr: boolean) {
    if (result.ok) return { ok: true, snapshot: project(result.snapshot, qr) }
    const { kind } = result.error
    return { ok: false, error: { kind, message: kind === 'field' ? 'Check the account configuration.' : 'Could not change the account.' } }
  }

  const accounts = ctx.configTree.transactions
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(new AccountError(403, 'Account access is no longer available.')))

  async function* watch(signal: AbortSignal) {
    try {
      // Headless Network does not load RPC unless a transport requests a watch.
      const { stream } = await import('@satoriapp/rpc')
      for await (const _ of stream<void>(signal, publish => {
        const stopConfig = ctx.on('config/changed', () => publish())
        const stopQr = ctx.on('internal/service', name => {
          if (name === 'networkLoginQr') publish()
        }, { global: true })
        publish()
        return () => { stopConfig(); stopQr() }
      })) {
        // Read from the granted tree; another scope's event is only an invalidation.
        yield project(accounts.snapshot(), !!ctx.get('networkLoginQr'))
      }
    } catch {
      throw new AccountError(503, 'Could not read account settings.')
    }
  }

  return async (route: string, payload: unknown, signal?: AbortSignal) => {
    lifetime.signal.throwIfAborted()
    if (route === 'network.snapshot' && record(payload) && payload.watch === true) {
      return watch(signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal)
    }

    const qr = ctx.get('networkLoginQr')
    const current = accounts.snapshot()
    if (route === 'network.snapshot') return project(current, !!qr)
    // No native or plugin error text is returned to a remote account client.
    const denied = () => { throw new AccountError(403, 'Account operation is not permitted.') }
    if (!record(payload) || typeof payload.id !== 'string') return denied()
    const { id } = payload
    const rule = rules.get(id)
    if (!rule) return denied()
    const entry = current.entries.find(entry => entry.id === id)
    if (route === 'network.create') {
      if (entry || !rule.create || Object.keys(payload).length !== 1
        || !current.catalog.some(plugin => plugin.name === rule.name && plugin.adapter)) return denied()
      return projectMutation(await accounts.create({ id, name: rule.name, config: { ...rule.create } }), !!qr)
    }
    if (!entry?.adapter || entry.name !== rule.name) return denied()
    if (route === 'network.remove') {
      if (!rule.remove || Object.keys(payload).length !== 1) return denied()
      return projectMutation(await accounts.remove(id, rule.name), !!qr)
    }
    if (route === 'network.update') {
      if (Object.keys(payload).some(key => key !== 'id' && key !== 'disabled' && key !== 'config')) return denied()
      const { disabled } = payload
      if (disabled !== undefined && (!rule.toggle || typeof disabled !== 'boolean')) return denied()
      let config: Record<string, Scalar> | undefined
      if (payload.config !== undefined) {
        if (!record(payload.config)) return denied()
        const patch = []
        for (const [key, value] of Object.entries(payload.config)) {
          if (!rule.fields.has(key)) return denied()
          if (keepSecret(value)) continue
          if (!scalar(value)) return denied()
          patch.push([key, value] as const)
        }
        if (patch.length) config = Object.fromEntries(patch)
      }
      return projectMutation(await accounts.update({ id, disabled, config }, rule.name), !!qr)
    }
    if (route !== 'network.qr' && route !== 'network.qr.refresh') return denied()
    const { sn } = payload
    if (!rule.qr || !qr || typeof sn !== 'number' || !Number.isSafeInteger(sn) || Object.keys(payload).length !== 2)
      return denied()
    try {
      if (route === 'network.qr') return await qr.read(id, sn)
      await qr.refresh(id, sn)
    } catch {
      throw new AccountError(404, 'Could not access the account login QR code.')
    }
  }
}

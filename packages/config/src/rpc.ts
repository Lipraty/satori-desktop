import { isDeepStrictEqual } from 'node:util'
import type {} from '@satoriapp/storage'
import type { Context } from 'cordis'
import { isMaskedSecret, type CatalogPlugin, type ConfigMutationResult, type ConfigSchema, type ConfigSchemaNode,
  type ConfigTreeSnapshot, type NetworkSnapshot, type StorageResult, type StorageStep } from '../shared/protocol.ts'
import { networkBots, onNetworkBotsChanged } from './network/logins.ts'
import { isConfig } from './schema.ts'
import type { ConfigTransactions } from './transactions.ts'

declare module 'cordis' {
  interface Events {
    'chat/windows/rebuild'(): boolean
  }
}

export function installConfigRpc(ctx: Context, api: ConfigTransactions) {
  const { rpc } = ctx
  rpc.handle('config.snapshot', function (params) {
    return params?.watch ? api.watch(this.signal) : api.snapshot()
  }, 'local')
  rpc.handle('config.create', api.create, 'local')
  rpc.handle('config.update', params => api.update(params), 'local')
  rpc.handle('config.remove', ({ id }) => api.remove(id), 'local')
  rpc.handle('config.reload', ({ id }) => api.reload(id), 'local')

  rpc.handle('config.mediaUsage', async function () {
    return ctx.get('storage')?.usage(this.signal) ?? null
  }, 'local')

  const steps: StorageStep[] = ['media', 'windows']
  let running = false
  rpc.handle('config.storage', async function ({ action }) {
    const { signal } = this
    if (action !== 'all' && !steps.includes(action)) throw new Error('Unknown storage action.')
    if (running) throw new Error('A storage operation is already in progress.')
    running = true
    const result: StorageResult = {}
    try {
      for (const step of steps) {
        if (action !== 'all' && step !== action) continue
        signal.throwIfAborted()
        try {
          let done: boolean | undefined
          if (step === 'windows') {
            done = ctx.bail(rpc, 'chat/windows/rebuild')
          } else {
            const storage = ctx.get('storage')
            if (storage) {
              await storage.clear()
              done = true
            }
          }
          signal.throwIfAborted()
          result[step] = done == null ? 'unavailable' : done ? 'ok' : 'failed'
        } catch {
          signal.throwIfAborted()
          result[step] = 'failed'
        }
      }
      return result
    } finally {
      running = false
    }
  }, 'local')
}

type Scalar = string | number | boolean | null

function scalar(value: unknown): value is Scalar {
  return value === null || typeof value === 'string' || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value))
}

function safeField(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][\w-]*$/.test(value) && value !== 'constructor' && value !== 'prototype'
}

function keepSecret(value: unknown) {
  return isMaskedSecret(value) && Object.keys(value).length === 1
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

export async function installAccountRpc(ctx: Context, accounts: ConfigTransactions) {
  // Standalone projects can run without the optional RPC peer.
  const { RpcError, stream } = await import('@satoriapp/rpc')
  const { rpc, accountPermissions: adapters } = ctx
  if (!isConfig(adapters)) throw new Error('Expected adapter permissions.')
  const rules = new Map(Object.entries(adapters).map(([id, rule]) => {
    if (!id || !isConfig(rule) || typeof rule.name !== 'string' || !rule.name
      || (rule.fields !== undefined && (!Array.isArray(rule.fields) || !rule.fields.every(safeField)))
      || ['toggle', 'remove', 'qr'].some(key => rule[key] !== undefined && typeof rule[key] !== 'boolean')
      || (rule.create !== undefined && (!isConfig(rule.create)
        || !Object.entries(rule.create).every(([key, value]) => safeField(key) && scalar(value)))))
      throw new Error('Invalid remote account adapter permission.')
    return [id, { ...rule, create: rule.create && { ...rule.create }, fields: new Set(rule.fields) }] as const
  }))

  function project(snapshot: ConfigTreeSnapshot): NetworkSnapshot {
    const qr = !!ctx.get('networkLoginQr')
    const entries: NetworkSnapshot['entries'][number][] = []
    const loginSerials = new Map<string, number[]>()
    for (const { id, name, adapter, disabled, conditional, label, state, config, schema } of snapshot.entries) {
      const rule = rules.get(id)
      if (!adapter || rule?.name !== name) continue
      const grantedSchema = filterSchema(schema, rule.fields)
      const fields = grantedSchema?.refs[grantedSchema.uid].dict
      const grantedConfig = config && fields && Object.fromEntries(Object.entries(config).filter(([key, value]) =>
        Object.hasOwn(fields, key) && (scalar(value) || keepSecret(value))))
      const permissions = { toggle: !conditional && !!rule.toggle, remove: !!rule.remove, qr: qr && !!rule.qr }
      const login_sns: number[] | undefined = permissions.qr ? [] : undefined
      if (login_sns) loginSerials.set(id, login_sns)
      entries.push({ id, name, adapter, disabled, label, state, parent: null, isGroup: false,
        inject: { services: {}, missing: [] }, provides: [], isolate: {}, schema: grantedSchema, config: grantedConfig,
        permissions, ...(login_sns && { login_sns }),
      })
    }
    if (loginSerials.size) {
      for (const { bot, owner } of networkBots(ctx)) {
        if (owner?.id && rules.get(owner.id)?.name === owner.name) loginSerials.get(owner.id)?.push(bot.sn)
      }
    }
    const catalog: (CatalogPlugin & { accountId: string })[] = []
    for (const [id, rule] of rules) {
      if (!rule.create || snapshot.entries.some(entry => entry.id === id)) continue
      const plugin = snapshot.catalog.find(plugin => plugin.adapter && plugin.name === rule.name)
      if (plugin) catalog.push({ accountId: id, name: plugin.name, label: plugin.label, adapter: true,
        isGroup: false, provides: [] })
    }
    return { entries, catalog, services: {}, saveError: snapshot.saveError }
  }

  function projectMutation(result: ConfigMutationResult): ConfigMutationResult {
    if (result.ok) return result
    const { kind } = result.error
    if (kind === 'reload-required') return result
    return { ok: false, error: { kind, message: kind === 'field' ? 'Check the account configuration.' : 'Could not change the account.' } }
  }

  function denied(): never {
    throw new RpcError(403, 'Account operation is not permitted.')
  }

  function permitted(payload: unknown, action: 'create' | 'remove' | 'update' | 'qr') {
    if (!isConfig(payload) || typeof payload.id !== 'string') return denied()
    const rule = rules.get(payload.id)
    if (!rule) return denied()
    let snapshot
    try { snapshot = accounts.snapshot() }
    catch { throw new RpcError(503, 'Could not read account settings.') }
    const entry = snapshot.entries.find(entry => entry.id === payload.id)
    if (action === 'create') {
      if (entry || !rule.create || Object.keys(payload).length !== 1
        || !snapshot.catalog.some(plugin => plugin.name === rule.name && plugin.adapter)) return denied()
    } else {
      if (!entry?.adapter || entry.name !== rule.name) return denied()
      if (action === 'remove' && (!rule.remove || Object.keys(payload).length !== 1)) return denied()
      if (action === 'qr' && (!rule.qr || !Number.isSafeInteger(payload.sn) || Object.keys(payload).length !== 2)) return denied()
      if (action === 'update') {
        if (Object.keys(payload).some(key => key !== 'id' && key !== 'disabled' && key !== 'config')) return denied()
        if (payload.disabled !== undefined && (!rule.toggle || typeof payload.disabled !== 'boolean')) return denied()
      }
    }
    return rule
  }

  async function* watch(signal: AbortSignal) {
    const lifetime = new AbortController()
    const active = AbortSignal.any([signal, lifetime.signal])
    let snapshot: ConfigTreeSnapshot | undefined
    let previous: NetworkSnapshot | undefined
    let failed = false
    try {
      for await (const _ of stream<void>(active, publish => {
        const stopBots = onNetworkBotsChanged(ctx, publish)
        const stopServices = ctx.on('internal/service', name => {
          if (name === 'satori' || name === 'networkLoginQr') publish()
        }, { global: true })
        async function configs() {
          for await (const next of accounts.watch(active)) {
            snapshot = next
            publish()
          }
        }
        void configs().catch(() => { failed = true; publish() })
        return () => { stopBots(); stopServices(); lifetime.abort() }
      })) {
        if (failed) throw new Error('Could not observe account settings.')
        if (!snapshot) continue
        const next = project(snapshot)
        if (isDeepStrictEqual(previous, next)) continue
        previous = next
        yield next
      }
      return previous!
    } catch {
      throw new RpcError(503, 'Could not read account settings.')
    }
  }

  rpc.handle('network.snapshot', function (params) {
    if (params?.watch === true) return watch(this.signal)
    try { return project(accounts.snapshot()) }
    catch { throw new RpcError(503, 'Could not read account settings.') }
  }, 'authenticated')
  rpc.handle('network.create', async params => {
    const { name, create } = permitted(params, 'create')
    return projectMutation(await accounts.create({ id: params.id, name, config: create }))
  }, 'authenticated')
  rpc.handle('network.remove', async params => {
    const { name } = permitted(params, 'remove')
    return projectMutation(await accounts.remove(params.id, name))
  }, 'authenticated')
  rpc.handle('network.update', async params => {
    const rule = permitted(params, 'update')
    let config: Record<string, Scalar> | undefined
    if (params.config !== undefined) {
      if (!isConfig(params.config)) return denied()
      for (const [key, value] of Object.entries(params.config)) {
        if (!rule.fields.has(key)) return denied()
        if (keepSecret(value)) continue
        if (!scalar(value)) return denied()
        config ??= {}
        config[key] = value
      }
    }
    return projectMutation(await accounts.update({ id: params.id, disabled: params.disabled, config }, rule.name))
  }, 'authenticated')

  async function qr<T>(params: { id: string, sn: number }, operation: (login: Context['networkLoginQr']) => Promise<T>) {
    permitted(params, 'qr')
    const login = ctx.get('networkLoginQr')
    if (!login) return denied()
    try { return await operation(login) }
    catch { throw new RpcError(404, 'Could not access the account login QR code.') }
  }
  rpc.handle('network.qr', params => qr(params, login => login.read(params.id, params.sn)), 'authenticated')
  rpc.handle('network.qr.refresh', params => qr(params, login => login.refresh(params.id, params.sn)), 'authenticated')
}

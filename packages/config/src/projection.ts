import { isDeepStrictEqual } from 'node:util'
import { isJsExpr, isRawValue, Spec, type SpecConfig } from '@cordisjs/spec'
import { Context, Inject, type Fiber } from 'cordis'
import type { CatalogPlugin, ConfigEntryState, ConfigServiceInfo, ConfigTreeEntry, ConfigTreeSnapshot } from '../shared/protocol.ts'
import { groupName, nested } from './groups.ts'
import { isAdapter, type PluginImports } from './imports.ts'
import type { ConfigInclude } from './repository.ts'
import { hasSecret, isConfig, redactConfig, schemaForSettings } from './schema.ts'

function rawConfig(config: unknown): Record<string, unknown> {
  if (isRawValue(config)) config = config.__rawValue
  return isConfig(config) ? config : {}
}

function serviceInfo(ctx: Context, name: string): ConfigServiceInfo {
  const impl = ctx.reflect.store[ctx[Context.isolate][name]]
  if (!impl?.ctx.fiber.isReady) return { available: false }
  return { available: true, provider: impl.ctx[Spec.key]?.config.id ?? impl.ctx.fiber.name }
}

function stateOf(spec: Spec | undefined, fiber: Fiber | undefined, stopped: boolean, outerMissing: boolean,
  observed?: { settled: boolean, failed: boolean }): ConfigEntryState {
  if (stopped) return 'stopped'
  if (observed?.failed) return 'failed'
  if (fiber?.isReady) return 'active'
  if (outerMissing || fiber && !fiber.isRunning) return 'pending'
  if (spec?.inertia || observed && !observed.settled) return 'loading'
  // The published Spec API does not expose the result of a dynamic inject
  // expression. With no reported fiber we cannot infer its condition result.
  if (spec && !fiber && isJsExpr(spec.config.disabled) && !isJsExpr(spec.config.inject)) return 'stopped'
  return 'pending'
}

export interface ConfigProjection {
  snapshot(): ConfigTreeSnapshot
  watch(signal: AbortSignal): AsyncGenerator<ConfigTreeSnapshot, ConfigTreeSnapshot>
  changed(): void
  reload(id: string, name: string): string | undefined
}

export function projectConfig(tree: ConfigInclude, imports: PluginImports): ConfigProjection {
  const ctx = tree.ctx
  const observing = new WeakMap<Spec, {
    config: SpecConfig
    work: Promise<unknown> | undefined
    state: Fiber['state'] | undefined
    settled: boolean
    failed: boolean
    error?: unknown
  }>()
  const invalidated = Symbol('config/changed')
  const changed = () => ctx.emit(invalidated)
  ctx.on('internal/status', fiber => {
    const spec = fiber.ctx[Spec.key]
    if (spec) observing.delete(spec)
    changed()
  }, { global: true })
  ctx.on('internal/service', changed, { global: true })

  async function* watch(signal: AbortSignal): AsyncGenerator<ConfigTreeSnapshot, ConfigTreeSnapshot> {
    // Standalone projects can run without the optional RPC peer.
    const { stream } = await import('@satoriapp/rpc')
    let previous: ConfigTreeSnapshot | undefined
    for await (const _ of stream<void>(signal, publish => {
      publish()
      return ctx.on(invalidated, publish)
    })) {
      if (signal.aborted) break
      const next = snapshot()
      if (isDeepStrictEqual(next, previous)) continue
      previous = next
      yield next
    }
    return previous!
  }

  function observe(spec: Spec, fiber: Fiber | undefined) {
    const work = spec.inertia
    const current = observing.get(spec)
    const state = fiber?.state
    if (current?.config === spec.config && current.work === work && current.state === state) return current
    const entry = { config: spec.config, work, state, settled: false, failed: false, error: undefined as unknown }
    observing.set(spec, entry)
    void spec.settle().then(() => {
      if (observing.get(spec) !== entry) return
      entry.settled = true
      changed()
    }, (error: unknown) => {
      if (observing.get(spec) !== entry) return
      entry.settled = entry.failed = true
      entry.error = error
      changed()
    })
    return entry
  }

  function snapshot(): ConfigTreeSnapshot {
    const entries: ConfigTreeEntry[] = []
    const provisionNames = new Set<string>()
    const knownProvisions = new Map<string, Set<string>>()
    const catalogProvisions = new Map<string, Set<string>>()
    for (const name of Object.getOwnPropertySymbols(ctx.reflect.store)) {
      const impl = ctx.reflect.store[name]
      provisionNames.add(impl.name)
      const spec = impl.ctx[Spec.key]
      if (!spec?.config.id || tree.resolve(spec.config.id) !== spec) continue
      let names = knownProvisions.get(spec.config.id)
      if (!names) knownProvisions.set(spec.config.id, names = new Set())
      names.add(impl.name)
      let catalogNames = catalogProvisions.get(spec.config.name)
      if (!catalogNames) catalogProvisions.set(spec.config.name, catalogNames = new Set())
      catalogNames.add(impl.name)
    }
    const catalog: CatalogPlugin[] = []
    const names = new Set(imports.catalog.keys())

    function walk(declarations: readonly SpecConfig[], parent: string | null = null, ancestorDisabled = false) {
      for (const decl of declarations) {
        const { id, name } = decl
        if (!id) continue
        const children = nested(decl)
        const isGroup = name === groupName
        names.add(name)
        const live = tree.resolve(id)
        const spec = live?.config.name === name ? live : undefined
        const fiber = spec && tree.component(spec)
        const disabled = decl.disabled === true
        const stopped = ancestorDisabled || (spec ? spec.config.disabled === true : disabled)
        const metadata = imports.metadata(name)
        const component = imports.component(name)
        const schema = imports.schema(name, fiber?.runtime?.Config ?? component?.Config)
        const liveInject = spec ? spec.config.inject : decl.inject
        const overrides = Inject.resolve(isJsExpr(liveInject) ? undefined : liveInject)
        const deps = { ...(fiber?.inject ?? Inject.resolve(component?.inject)), ...overrides }
        const missing: string[] = []
        const services = Object.fromEntries(Object.keys(deps).map(service => {
          provisionNames.add(service)
          const info = serviceInfo(fiber?.ctx ?? spec?.ctx ?? ctx, service)
          if (!info.available) missing.push(service)
          return [service, info]
        }))
        const observed = !stopped && spec ? observe(spec, fiber) : undefined
        const error = observed?.error
        const state = stateOf(spec, fiber, stopped, missing.some(service => Object.hasOwn(overrides, service)), observed)
        const sensitive = state === 'failed' && (schema ? hasSecret(schema) : decl.config != null)
        const provides = new Set([...(metadata?.provides ?? []), ...(knownProvisions.get(id) ?? [])])
        entries.push({
          id, base: tree.base(decl), parent, name, label: metadata?.label, adapter: !isGroup && (metadata?.adapter ?? isAdapter(name)), isGroup, disabled, state,
          conditional: isJsExpr(decl.disabled) || undefined,
          error: state === 'failed' ? sensitive || !(error instanceof Error) ? 'Plugin failed to load.' : error.message : undefined,
          inject: { services, missing },
          provides: [...provides], isolate: decl.isolate ?? {},
          schema: schema && schemaForSettings(schema), config: schema && redactConfig(schema, rawConfig(decl.config)),
        })
        if (children) walk(children, id, state === 'stopped')
      }
    }
    walk(tree.declarations)
    for (const name of names) {
      const metadata = imports.metadata(name)
      const provides = [...new Set([...(metadata?.provides ?? []), ...(catalogProvisions.get(name) ?? [])])]
      for (const service of provides) provisionNames.add(service)
      const isGroup = name === groupName
      catalog.push({ name, label: metadata?.label, adapter: !isGroup && (metadata?.adapter ?? isAdapter(name)), isGroup, provides })
    }
    const services = Object.fromEntries([...provisionNames].sort().map(name => [name, serviceInfo(ctx, name)]))
    return { entries, catalog, services, saveError: tree.saveError }
  }

  function reload(id: string, name: string): string | undefined {
    const spec = tree.resolve(id)
    if (!spec || name !== spec.config.name) {
      return 'No running declaration has that ID.'
    }
    const fiber = tree.component(spec)
    if (!fiber && !observing.get(spec)?.failed) return 'This plugin is not ready to reload.'
    observing.delete(spec)
    if (fiber) fiber.restart()
    else spec.ctx.fiber.restart()
    changed()
  }

  return { snapshot, changed, watch, reload }
}

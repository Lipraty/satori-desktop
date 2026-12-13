import { isDeepStrictEqual } from 'node:util'
import { isJsExpr, isRawValue, Spec, type SpecConfig } from '@cordisjs/spec'
import { Context, FiberState, Inject, type Fiber } from 'cordis'
import type Schema from 'schemastery'
import type { CatalogPlugin, ConfigEntryState, ConfigSchema, ConfigServiceInfo, ConfigTreeEntry, ConfigTreeSnapshot } from '../shared/protocol.ts'
import { isAdapter } from './catalog.ts'
import { groupName, nested, type ConfigDeclaration } from './groups.ts'
import type { PluginImports } from './imports.ts'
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

function stateOf(spec: Spec | undefined, fiber: Fiber | undefined, stopped: boolean, missing: readonly string[], failed: boolean): ConfigEntryState {
  if (stopped) return 'stopped'
  if (failed || fiber?.state === FiberState.FAILED) return 'failed'
  if (fiber?.isReady) return 'active'
  if (missing.length || fiber && !fiber.isRunning) return 'pending'
  return !spec || spec.inertia || fiber ? 'loading' : 'stopped'
}

export type ConfigProjection = ReturnType<typeof projectConfig>

export function projectConfig(tree: ConfigInclude, imports: PluginImports) {
  const ctx = tree.ctx
  const failures = new WeakMap<Spec, unknown>()
  const observing = new WeakMap<Spec, { config: SpecConfig, work: Promise<unknown> | undefined, state: Fiber['state'] | undefined }>()
  const knownProvisions = new Map<string, Set<string>>()
  const schemas = new WeakMap<Schema, ConfigSchema>()
  const invalidated = Symbol('config/changed')
  const changed = () => ctx.emit(invalidated)

  async function* watch(signal: AbortSignal, project?: (value: ConfigTreeSnapshot) => ConfigTreeSnapshot) {
    const { stream } = await import('@satoriapp/rpc')
    let previous: ConfigTreeSnapshot | undefined
    for await (const _ of stream<void>(signal, publish => {
      const stop = ctx.on(invalidated, publish)
      const status = ctx.on('internal/status', () => publish(), { global: true })
      const services = ctx.on('internal/service', () => publish(), { global: true })
      publish()
      return () => { stop(); status(); services() }
    })) {
      if (signal.aborted) break
      const current = snapshot()
      const next = project ? project(current) : current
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
    if (current?.config === spec.config && current.work === work && current.state === state) return
    const entry = { config: spec.config, work, state }
    observing.set(spec, entry)
    if (current?.config !== spec.config) failures.delete(spec)
    void spec.settle().then(() => {
      if (observing.get(spec) === entry && failures.delete(spec)) changed()
    }, (error: unknown) => {
      if (observing.get(spec) !== entry) return
      failures.set(spec, error)
      changed()
    })
  }

  function plugin(name: string, from?: string, fiber?: Fiber) {
    const metadata = imports.metadata(name, from)
    const component = imports.component(name, from)
    const schema = imports.schema(name, fiber?.runtime?.Config ?? component?.Config, from)
    if (schema && !schemas.has(schema)) schemas.set(schema, schemaForSettings(schema))
    return { metadata, component, schema }
  }

  function snapshot(): ConfigTreeSnapshot {
    const entries: ConfigTreeEntry[] = []
    const provisionNames = new Set<string>()
    for (const name of Object.getOwnPropertySymbols(ctx.reflect.store)) {
      const impl = ctx.reflect.store[name]
      provisionNames.add(impl.name)
      const spec = impl.ctx[Spec.key]
      if (!spec?.config.id || tree.resolve(spec.config.id) !== spec) continue
      let names = knownProvisions.get(spec.config.name)
      if (!names) knownProvisions.set(spec.config.name, names = new Set())
      names.add(impl.name)
    }
    const catalog: CatalogPlugin[] = []
    const names = new Set(imports.catalog.keys())

    function walk(declarations: readonly ConfigDeclaration[], parent: string | null = null, ancestorDisabled = false) {
      for (const decl of declarations) {
        const { id, from } = decl
        if (!id) continue
        const children = nested(decl)
        const isGroup = decl.name === groupName
        const name = isGroup ? decl.package ?? groupName : decl.name
        if (!from) names.add(name)
        const spec = tree.resolve(id)
        const fiber = spec?.componentFiber
        const disabled = spec?.disabled ?? decl.disabled === true
        const stopped = ancestorDisabled || disabled
        if (spec && !stopped) observe(spec, fiber)
        const { metadata, component, schema } = plugin(name, from, fiber)
        const config = rawConfig(decl.config)
        const overrides = Inject.resolve(isJsExpr(decl.inject) ? undefined : decl.inject)
        const deps = new Set([...Object.keys(fiber?.inject ?? Inject.resolve(component?.inject)), ...Object.keys(overrides)])
        const services = Object.fromEntries([...deps].map(service => [service, serviceInfo(fiber?.ctx ?? spec?.ctx ?? ctx, service)]))
        for (const service of deps) provisionNames.add(service)
        const missing = Object.keys(services).filter(service => !services[service].available)
        const error = !stopped && spec ? failures.get(spec) : undefined
        const state = stateOf(spec, fiber, stopped, missing, Boolean(error))
        const sensitive = schema ? hasSecret(schema) : decl.config != null
        const provides = new Set([...(metadata?.provides ?? []), ...(knownProvisions.get(name) ?? [])])
        entries.push({
          id, parent, name, label: metadata?.label, adapter: !isGroup && (metadata?.adapter ?? isAdapter(name)), isGroup, disabled, state,
          conditional: isJsExpr(decl.disabled) || undefined,
          error: state === 'failed' ? sensitive || !(error instanceof Error) ? 'Plugin failed to load.' : error.message : undefined,
          inject: { services, missing },
          provides: [...provides], isolate: decl.isolate ?? {},
          schema: schema && schemas.get(schema), config: schema && redactConfig(schema, config),
        })
        if (children) walk(children, id, stopped)
      }
    }
    walk(tree.entries)
    for (const name of names) {
      const metadata = imports.metadata(name)
      const provides = [...new Set([...(metadata?.provides ?? []), ...(knownProvisions.get(name) ?? [])])]
      for (const service of provides) provisionNames.add(service)
      const isGroup = name === groupName || !!metadata?.group
      catalog.push({ name, label: metadata?.label, adapter: !isGroup && (metadata?.adapter ?? isAdapter(name)), isGroup, provides })
    }
    const services = Object.fromEntries([...provisionNames].sort().map(name => [name, serviceInfo(ctx, name)]))
    return { entries, catalog, services }
  }

  function reload(id: string): string | undefined {
    const spec = tree.resolve(id)
    if (!spec) return 'No running declaration has that ID.'
    const fiber = spec.componentFiber
    if (!fiber && !failures.has(spec)) return 'This plugin is not ready to reload.'
    failures.delete(spec)
    observing.delete(spec)
    if (fiber) fiber.restart()
    else spec.ctx.fiber.restart()
    changed()
  }

  return { snapshot, changed, watch, reload }
}

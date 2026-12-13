import { isDeepStrictEqual } from 'node:util'
import { isJsExpr, isRawValue, validateSpecConfig, type SpecConfig } from '@cordisjs/spec'
import type { Context } from 'cordis'
import Schema from 'schemastery'
import type { ConfigCreateParams, ConfigMutationResult, ConfigTreeSnapshot, ConfigUpdateParams } from '../shared/protocol.ts'
import { addPackageGroup, declaration, groupName, type ConfigDeclaration } from './groups.ts'
import type { PluginImports } from './imports.ts'
import type { ConfigProjection } from './projection.ts'
import type { ConfigInclude, EditManifest } from './repository.ts'
import { hasSecret, isConfig, restoreConfig } from './schema.ts'

const packageName = /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/
const relativeModule = /^\.\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/

type Failure = Extract<ConfigMutationResult, { ok: false }>

export interface ConfigTransactions {
  snapshot(): ConfigTreeSnapshot
  create(params: ConfigCreateParams): Promise<ConfigMutationResult>
  update(params: Pick<ConfigUpdateParams, 'id' | 'disabled' | 'config'>, expectedName: string): Promise<ConfigMutationResult>
  remove(id: string, expectedName: string): Promise<ConfigMutationResult>
}

// Disk manifests are trusted code; RPC edits can only supply literal data.
function isLiteral(value: unknown): boolean {
  if (isJsExpr(value) || isRawValue(value)) return false
  return !value || typeof value !== 'object' || Object.values(value).every(isLiteral)
}

function failure(kind: Failure['error']['kind'], message: string, path?: readonly string[]): Failure {
  return { ok: false, error: { kind, message, path } }
}

function checkDeclaration(decl: SpecConfig) {
  const issue = validateSpecConfig(decl)[0]
  if (issue) return failure('field', issue.message, issue.path?.map(String))
}

async function validateConfig(imports: PluginImports, { name, from }: ConfigDeclaration, value: Record<string, unknown>,
  previous: Record<string, unknown>, scoped = false) {
  let component
  try {
    component = await imports.load(name, from)
  } catch {
    return { error: failure('field', 'Could not load the plugin configuration schema.', ['config']) } as const
  }
  const schema = imports.schema(name, component.Config, from)
  const restored = schema ? restoreConfig(schema, value, previous) : value
  // Restore granted secret fields without normalizing, clearing, or rewriting
  // any of the hidden fields the account editor was not allowed to send.
  const config = scoped
    ? { ...previous, ...Object.fromEntries(Object.keys(value).map(key => [key, restored[key]])) }
    : restored
  try {
    if (schema) schema(structuredClone(config))
    else if (component.Config) {
      const result = await component.Config['~standard'].validate(structuredClone(config))
      if (result.issues?.length) return { error: failure('field', 'Invalid plugin configuration.', ['config']) } as const
    }
  } catch (error) {
    const invalid = Schema.ValidationError.is(error)
    const field = invalid ? error.options.path?.map(String) ?? [] : []
    const message = !schema || hasSecret(schema, field) ? 'Check the value for this field.'
      : invalid ? error.message : 'Invalid plugin configuration.'
    return { error: failure('field', message, ['config', ...field]) } as const
  }
  return { config } as const
}

export function installConfigRpc(ctx: Context, tree: ConfigInclude, imports: PluginImports, projection: ConfigProjection): ConfigTransactions {
  const { snapshot, changed, reload } = projection
  let queue = Promise.resolve()

  function mutate(operation: () => Promise<ConfigMutationResult> | ConfigMutationResult) {
    const task = queue.then(async () => {
      if (!ctx.fiber.isRunning) return failure('entry', 'The plugin configuration is closed.')
      try { return await operation() } catch {
        return failure('entry', 'Could not change the plugin declaration.')
      }
    })
    queue = task.then(() => {})
    return task
  }

  function save(edit: EditManifest) {
    return mutate(async () => {
      const result = await tree.save(ctx.std.fs, edit)
      if ('ok' in result) return result
      if (!result.saved) return failure('save', 'Could not save plugin configuration to disk.')
      changed()
      return { ok: true, snapshot: snapshot() }
    })
  }

  function create({ name, id, parent, disabled, config }: ConfigCreateParams) {
    return save(async (writer, entries) => {
      if (typeof name !== 'string' || !(imports.catalog.has(name) || packageName.test(name) || relativeModule.test(name))) {
        return failure('field', 'Expected a package name or relative module path.', ['name'])
      }
      if (disabled !== undefined && typeof disabled !== 'boolean') return failure('field', 'Expected a boolean.', ['disabled'])
      if (id !== undefined && declaration(entries, id)) return failure('entry', 'A declaration already has that ID.', ['id'])
      if (parent !== undefined && declaration(entries, parent)?.name !== groupName) return failure('entry', 'Unknown parent group.', ['parent'])
      if (config !== undefined && (!isConfig(config) || !isLiteral(config))) return failure('field', 'Expected a literal configuration object.', ['config'])
      const metadata = await imports.describe(name)
      let decl: ConfigDeclaration = { name, id, disabled }
      if (name === groupName || metadata?.group) {
        if (config && Object.keys(config).length) return failure('field', 'Create entries inside this group instead.', ['config'])
        if (name === groupName) {
          decl.config = { __rawValue: [] }
        } else {
          try { decl = await addPackageGroup(imports, decl, entries) } catch {
            return failure('entry', 'Could not initialize the selected package group.')
          }
        }
      } else if (config === undefined && metadata) {
        try { await imports.load(name) } catch { return failure('entry', 'Could not load the selected plugin.') }
      } else if (config !== undefined) {
        const result = await validateConfig(imports, decl, config, {})
        if (result.error) return result.error
        decl.config = result.config
      }
      const issue = checkDeclaration(decl)
      if (issue) return issue
      const created = writer.create(decl, parent ?? null)
      return { id: created, matches: next => {
        const saved = declaration(next, created)
        return saved?.name === decl.name && saved.package === decl.package
      } }
    })
  }

  function update({ id, disabled, config, inject, isolate, intercept }: ConfigUpdateParams, expectedName?: string) {
    return save(async (writer, entries) => {
      const current = declaration(entries, id)
      if (!current || (expectedName !== undefined && current.name !== expectedName)) {
        return failure('entry', 'Unknown plugin declaration.', ['id'])
      }
      const patch: Omit<Partial<SpecConfig>, 'id'> = {}
      if (disabled !== undefined) {
        if (typeof disabled !== 'boolean') return failure('field', 'Expected a boolean.', ['disabled'])
        patch.disabled = disabled
      }
      if (inject !== undefined) {
        if (!isConfig(inject) || !isLiteral(inject)) return failure('field', 'Expected literal injection overrides.', ['inject'])
        patch.inject = inject
      }
      if (intercept !== undefined) {
        if (!isConfig(intercept) || !isLiteral(intercept)) return failure('field', 'Expected literal interception overrides.', ['intercept'])
        patch.intercept = intercept
      }
      if (isolate !== undefined) {
        if (!isConfig(isolate)) return failure('field', 'Expected a service isolation object.', ['isolate'])
        patch.isolate = Object.fromEntries(Object.entries(isolate).filter((entry): entry is [string, true | string] => entry[1] !== false))
      }
      if (config !== undefined) {
        if (!isConfig(config) || !isLiteral(config)) return failure('field', 'Expected a literal configuration object.', ['config'])
        if (current.name === groupName) return failure('field', 'Edit the group’s child declarations instead.', ['config'])
        const previous: unknown = isRawValue(current.config) ? current.config.__rawValue : current.config
        if (previous != null && (!isConfig(previous) || isJsExpr(previous))) {
          return failure('field', 'This configuration cannot be edited as a literal object.', ['config'])
        }
        if (expectedName !== undefined && Object.values(config).some(value => value !== null
          && typeof value !== 'string' && typeof value !== 'boolean'
          && !(typeof value === 'number' && Number.isFinite(value)))) {
          return failure('field', 'Expected literal account fields.', ['config'])
        }
        const result = await validateConfig(imports, current, config, previous ?? {}, expectedName !== undefined)
        if (result.error) return result.error
        patch.config = isRawValue(current.config) ? { __rawValue: result.config } : result.config
      }
      const issue = checkDeclaration({ ...current, ...patch })
      if (issue) return issue
      const changes = Object.entries(patch)
      const matchesEntry = (decl: SpecConfig) => decl.name === current.name
        && changes.every(([key, value]) => isDeepStrictEqual(decl[key as keyof SpecConfig], value))
      const unchanged = matchesEntry(current)
      if (!unchanged) writer.update(id, patch)
      return { id, unchanged, matches: next => {
        const saved = declaration(next, id)
        return !!saved && matchesEntry(saved)
      } }
    })
  }

  function remove(id: string, expectedName?: string) {
    return save(async (writer, entries) => {
      const current = declaration(entries, id)
      if (!current || (expectedName !== undefined && current.name !== expectedName)) {
        return failure('entry', 'Unknown plugin declaration.', ['id'])
      }
      writer.remove(id)
      return { id, matches: next => !declaration(next, id) }
    })
  }

  ctx.inject(['rpc'], scope => {
    const rpc = scope.rpc
    rpc.handle('config.snapshot', (params, signal) => params?.watch ? watch(signal) : snapshot())
    async function* watch(signal: AbortSignal) {
      // The config host also runs headless in projects without RPC installed.
      const { stream } = await import('@satoriapp/rpc')
      yield* stream<ConfigTreeSnapshot>(signal, publish => {
        const dispose = scope.on('config/changed', publish)
        publish(snapshot())
        return dispose
      })
      return snapshot()
    }
    rpc.handle('config.create', create)
    rpc.handle('config.update', params => update(params))
    rpc.handle('config.remove', ({ id }) => remove(id))
    rpc.handle('config.reload', ({ id }) => mutate(() => {
      if (tree.resolve(id)?.config.disabled === true) return failure('entry', 'Enable this plugin before reloading it.', ['disabled'])
      const error = reload(id)
      return error ? failure('entry', error) : { ok: true, snapshot: snapshot() }
    }))
  })
  ctx.effect(() => () => queue)

  // In-process only. The caller authorizes names and fields; the transaction
  // checks the persisted declaration still matches that authorization.
  return {
    snapshot,
    create,
    update: ({ id, disabled, config }, expectedName) => update({ id, disabled, config }, expectedName),
    remove: (id, expectedName) => remove(id, expectedName),
  }
}

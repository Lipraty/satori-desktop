import { isDeepStrictEqual } from 'node:util'
import { isJsExpr, isRawValue, validateSpecConfig, type SpecConfig } from '@cordisjs/spec'
import Schema from 'schemastery'
import type { ConfigCreateParams, ConfigFailure, ConfigMutationResult, ConfigUpdateParams } from '../shared/protocol.ts'
import { groupName } from './groups.ts'
import type { PluginImports } from './imports.ts'
import type { ConfigProjection } from './projection.ts'
import type { ConfigInclude } from './repository.ts'
import { hasSecret, isConfig, restoreConfig } from './schema.ts'

const packageName = /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/
const relativeModule = /^\.\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/

export interface ConfigTransactions extends Pick<ConfigProjection, 'snapshot' | 'watch'> {
  create(params: ConfigCreateParams): Promise<ConfigMutationResult>
  update(params: ConfigUpdateParams & { base?: string }, expectedName?: string): Promise<ConfigMutationResult>
  remove(id: string, expectedName?: string): Promise<ConfigMutationResult>
  reload(id: string): Promise<ConfigMutationResult>
}

// Disk manifests are trusted code; RPC edits can only supply literal data.
function isLiteral(value: unknown): boolean {
  return !isJsExpr(value) && !isRawValue(value) && (!value || typeof value !== 'object' || Object.values(value).every(isLiteral))
}

function failure(kind: ConfigFailure['error']['kind'], message: string, path?: readonly string[]): ConfigFailure {
  return { ok: false, error: { kind, message, path } }
}

// YAML and JSON omit undefined object properties and serialize unset array
// elements as null. Keep the original draft and normalize only verification.
function serialized(value: unknown): unknown {
  if (isConfig(value)) return Object.fromEntries(Object.entries(value)
    .filter(([, child]) => child !== undefined).map(([key, child]) => [key, serialized(child)]))
  if (Array.isArray(value)) return value.map(child => serialized(child) ?? null)
  return value
}

function checkDeclaration(decl: SpecConfig) {
  const issue = validateSpecConfig(decl)[0]
  if (issue) return failure('field', issue.message, issue.path?.map(String))
}

async function validateConfig(imports: PluginImports, { name }: SpecConfig, value: unknown,
  previous?: Record<string, unknown>, scoped = false) {
  let component
  try {
    component = await imports.load(name)
  } catch {
    return { error: failure('field', 'Could not load the plugin configuration schema.', ['config']) } as const
  }
  const schema = imports.schema(name, component.Config)
  let config = value
  if (previous && isConfig(value)) {
    const restored = schema ? restoreConfig(schema, value, previous) : value
    // Scoped account edits must not rewrite the fields the user cannot see.
    config = scoped
      ? { ...previous, ...Object.fromEntries(Object.keys(value).map(key => [key, restored[key]])) }
      : restored
  }
  try {
    if (schema) schema(structuredClone(config))
    if (component.Config && component.Config !== schema) {
      const result = component.Config['~standard'].validate(structuredClone(config))
      if ('then' in result) return { error: failure('field', 'Async configuration validation is not supported.', ['config']) } as const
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

export function createTransactions(tree: ConfigInclude, imports: PluginImports, projection: ConfigProjection): ConfigTransactions {
  function create({ name, id, parent, disabled, config }: ConfigCreateParams) {
    return tree.save(async ({ byId }) => {
      if (typeof name !== 'string' || !(imports.catalog.has(name) || packageName.test(name) || relativeModule.test(name))) {
        return failure('field', 'Expected a package name or relative module path.', ['name'])
      }
      if (disabled !== undefined && typeof disabled !== 'boolean') return failure('field', 'Expected a boolean.', ['disabled'])
      if (id !== undefined && byId.has(id)) return failure('entry', 'A declaration already has that ID.', ['id'])
      if (parent !== undefined && byId.get(parent)?.name !== groupName) return failure('entry', 'Unknown parent group.', ['parent'])
      if (config !== undefined && (!isConfig(config) || !isLiteral(config))) return failure('field', 'Expected a literal configuration object.', ['config'])
      const decl: SpecConfig = { name, id, disabled }
      if (name === groupName) {
        if (config && Object.keys(config).length) return failure('field', 'Create entries inside this group instead.', ['config'])
        decl.config = { __rawValue: [] }
      } else if (config !== undefined || disabled !== true) {
        const result = await validateConfig(imports, decl, config, config === undefined ? undefined : {})
        if (result.error) return result.error
        if (config !== undefined) decl.config = result.config
      }
      return checkDeclaration(decl) ?? (() => {
        const id = tree.create(decl, parent)
        return ({ byId, parents }) => {
          const actual = byId.get(id)
          if (!actual) return parent !== undefined && byId.get(parent)?.name !== groupName ? 'conflict' : 'unsaved'
          return parents.get(id) === (parent ?? null) && isDeepStrictEqual(actual, serialized({ ...decl, id }))
            ? 'saved' : 'conflict'
        }
      })
    })
  }

  function update({ id, base, disabled, config, inject, isolate, intercept }: ConfigUpdateParams & { base?: string }, expectedName?: string) {
    return tree.save(async ({ byId }) => {
      const current = byId.get(id)
      if (!current || (expectedName !== undefined && current.name !== expectedName)) return failure('entry', 'Unknown plugin declaration.', ['id'])
      const patch: Omit<Partial<SpecConfig>, 'id'> = {}
      if (disabled !== undefined) {
        if (isJsExpr(current.disabled)) return failure('field', 'Enablement is controlled by a configuration expression.', ['disabled'])
        if (typeof disabled !== 'boolean') return failure('field', 'Expected a boolean.', ['disabled'])
        patch.disabled = disabled
      }
      if (inject !== undefined && (!isConfig(inject) || !isLiteral(inject))) return failure('field', 'Expected literal injection overrides.', ['inject'])
      if (intercept !== undefined && (!isConfig(intercept) || !isLiteral(intercept))) return failure('field', 'Expected literal interception overrides.', ['intercept'])
      if (inject !== undefined) patch.inject = inject
      if (intercept !== undefined) patch.intercept = intercept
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
        const result = await validateConfig(imports, current, config, previous ?? {}, expectedName !== undefined)
        if (result.error) return result.error
        patch.config = isRawValue(current.config) ? { __rawValue: result.config } : result.config
      }
      if (disabled === false && config === undefined && current.name !== groupName) {
        const value: unknown = isRawValue(current.config) ? current.config.__rawValue : current.config
        // Expressions are evaluated only by native Spec in their own context.
        if (isRawValue(current.config) || isLiteral(value)) {
          const result = await validateConfig(imports, current, value)
          if (result.error) return result.error
        }
      }
      return checkDeclaration({ ...current, ...patch }) ?? (() => {
        tree.update(id, patch)
        return ({ byId }) => {
          const actual = byId.get(id)
          if (!actual) return 'conflict'
          let conflict = actual.name !== current.name
          for (const [key, value] of Object.entries(patch)) {
            const field = key as keyof SpecConfig
            if (isDeepStrictEqual(actual[field], serialized(value ?? undefined))) continue
            if (isDeepStrictEqual(actual[field], current[field])) return 'unsaved'
            conflict = true
          }
          return conflict ? 'conflict' : 'saved'
        }
      })
    }, expectedName === undefined ? { id, base } : undefined)
  }

  function remove(id: string, expectedName?: string) {
    return tree.save(({ byId }) => {
      const current = byId.get(id)
      if (!current || (expectedName !== undefined && current.name !== expectedName)) return failure('entry', 'Unknown plugin declaration.', ['id'])
      return () => {
        tree.remove(id)
        return ({ byId }) => {
          const actual = byId.get(id)
          if (!actual) return 'saved'
          return isDeepStrictEqual(actual, current) ? 'unsaved' : 'conflict'
        }
      }
    })
  }

  async function reload(id: string): Promise<ConfigMutationResult> {
    const entry = projection.snapshot().entries.find(entry => entry.id === id)
    if (!entry) return failure('entry', 'Unknown plugin declaration.', ['id'])
    if (entry.state === 'stopped') return failure('entry', 'Enable this plugin before reloading it.', ['disabled'])
    const error = projection.reload(id, entry.name)
    return error ? failure('entry', error) : { ok: true }
  }

  return { snapshot: projection.snapshot, watch: projection.watch, create, update, remove, reload }
}

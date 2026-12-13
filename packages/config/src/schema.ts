import type Schema from 'schemastery'
import { isMaskedSecret, maskedSecret, type ConfigSchema, type ConfigSchemaNode } from '../shared/protocol.ts'

export function isConfig(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function own(value: Record<string, unknown> | unknown[] | undefined, key: string | number): unknown {
  return value && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined
}

function children(schema: Schema): Schema[] {
  return [
    ...(schema.list ?? []), ...Object.values(schema.dict ?? {}),
    ...(schema.inner ? [schema.inner] : []), ...(schema.sKey ? [schema.sKey] : []),
  ]
}

export function hasSecret(schema: Schema, path: readonly PropertyKey[] = [], seen = new Set<Schema>()): boolean {
  if (schema.meta.role === 'secret') return true
  if (seen.has(schema)) return false
  seen.add(schema)
  if (!path.length) return children(schema).some(child => hasSecret(child, path, seen))
  const [key, ...rest] = path
  if (schema.type === 'object') {
    const child = schema.dict?.[String(key)]
    return !!child && hasSecret(child, rest)
  }
  if (schema.type === 'array' || schema.type === 'dict' || schema.type === 'tuple') {
    if (schema.sKey && hasSecret(schema.sKey)) return true
    const child = schema.inner ?? schema.list?.[Number(key)]
    return !!child && hasSecret(child, rest)
  }
  return children(schema).some(child => hasSecret(child, path, seen))
}

type SecretMapper = (value: unknown, previous: unknown, schema: Schema, index?: number) => unknown

// Follow the schema rather than serializing resolved output: transforms may return
// values of another type and may even derive values from a secret.
function mapSecrets(
  schema: Schema, value: unknown, previous: unknown, map: SecretMapper,
  index?: number, defaultsInUse?: Set<Schema>,
): unknown {
  if (defaultsInUse && value === undefined && schema.meta.default !== undefined) {
    if (defaultsInUse.has(schema)) return value
    defaultsInUse.add(schema)
    try {
      return mapSecrets(schema, schema.meta.default, previous, map, index, defaultsInUse)
    } finally {
      defaultsInUse.delete(schema)
    }
  }
  if (schema.meta.role === 'secret') return map(value, previous, schema, index)
  switch (schema.type) {
    case 'lazy':
    case 'transform': return mapSecrets(schema.inner!, value, previous, map, index, defaultsInUse)
    case 'union':
    case 'intersect': return schema.list!.reduce((result, child) => mapSecrets(child, result, previous, map, index, defaultsInUse), value)
    case 'object':
    case 'dict': {
      if (schema.sKey && hasSecret(schema.sKey)) return map(value, previous, schema, index)
      const old = isConfig(previous) ? previous : undefined
      if (!isConfig(value) && !(value === undefined && old)) return value
      const data = isConfig(value) ? value : undefined
      let result = data
      const keys = schema.type === 'object' ? Object.keys(schema.dict!) : Object.keys(data ?? {})
      for (const key of keys) {
        const child = schema.inner ?? schema.dict![key]
        const current = own(data, key)
        const next = mapSecrets(child, current, own(old, key), map, undefined, defaultsInUse)
        if (next !== current) result = { ...result, [key]: next }
      }
      return result
    }
    case 'array':
    case 'tuple': {
      if (!Array.isArray(value)) return value
      const old = Array.isArray(previous) ? previous : undefined
      let result = value
      for (let i = 0; i < value.length; i++) {
        const child = schema.inner ?? schema.list?.[i]
        if (!child) continue
        const current = value[i]
        const index = isMaskedSecret(current) && Number.isSafeInteger(current.index) ? current.index! : i
        const next = mapSecrets(child, current, own(old, index), map, i, defaultsInUse)
        if (next === current) continue
        if (result === value) result = value.slice()
        result[i] = next
      }
      return result
    }
    default: return value
  }
}

export function redactConfig(schema: Schema, config: Record<string, unknown>): Record<string, unknown> {
  return mapSecrets(schema, config, undefined, (value, _previous, { meta }, index) => {
    const secret = value ?? meta.default
    if (secret === undefined || secret === null || secret === '') return undefined
    return index === undefined ? maskedSecret : { ...maskedSecret, index }
  }, undefined, new Set()) as Record<string, unknown> ?? {}
}

export function restoreConfig(schema: Schema, config: Record<string, unknown>, previous: Record<string, unknown>) {
  const effective = mapSecrets(schema, previous, undefined, value => value, undefined, new Set())
  return mapSecrets(schema, config, effective, (value, old, field) => {
    if (value === null) return field.type === 'string' ? '' : null
    return value === undefined || value === '' || isMaskedSecret(value) ? old : value
  }) as Record<string, unknown>
}

type SchemaNode = ConfigSchemaNode & { callback?: unknown, builder?: unknown }

type SchemaJson = { uid: number, refs: Record<number, SchemaNode> }

export function schemaForSettings(schema: Schema): ConfigSchema {
  const { uid, refs } = schema.toJSON() as unknown as SchemaJson
  const nodes = new Map<number, Schema>()
  function index(node: Schema) {
    if (nodes.has(node.uid)) return
    nodes.set(node.uid, node)
    children(node).forEach(index)
  }
  index(schema)

  const publicRefs: Record<number, ConfigSchemaNode> = {}
  function expose(id: number) {
    if (id in publicRefs) return
    const node = refs[id]
    const { callback, builder, ...shape } = node
    // Schemastery reconstructs serialized callbacks with new Function. Settings
    // only needs the shape; validation still uses the original server schema.
    const { default: fallback, ...meta } = node.meta
    if (meta.role === 'secret') {
      const { pattern, extra, ...publicMeta } = meta
      publicRefs[id] = { type: 'string', meta: publicMeta }
      return
    }
    publicRefs[id] = {
      ...shape,
      meta: fallback === undefined ? meta : { ...meta, default: mapSecrets(nodes.get(id)!, fallback, undefined, () => undefined) },
    }
    for (const child of [node.inner, node.sKey, ...node.list ?? [], ...Object.values(node.dict ?? {})]) {
      if (child !== undefined) expose(child)
    }
  }
  expose(uid)
  return { uid, refs: publicRefs }
}

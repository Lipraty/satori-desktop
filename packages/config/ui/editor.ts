import type { ConfigSchema, ConfigTreeEntry } from '../shared/protocol.ts'

export type ConfigDraft = Record<string, unknown>
export type IsolateDraft = Record<string, boolean | string>

export const emptyConfig: Readonly<ConfigDraft> = Object.freeze({})

// Form inputs temporarily use undefined to represent an unset JSON property.
export function sameDraft(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left)) {
    return Array.isArray(right) && left.length === right.length && left.every((value, index) => sameDraft(value, right[index]))
  }
  if (Array.isArray(right)) return false
  const a = left as ConfigDraft
  const b = right as ConfigDraft
  for (const key of Object.keys(a)) if (!sameDraft(a[key], Object.hasOwn(b, key) ? b[key] : undefined)) return false
  for (const key of Object.keys(b)) if (b[key] !== undefined && !Object.hasOwn(a, key)) return false
  return true
}

export function schemaHasFields(schema: ConfigSchema | undefined): boolean {
  if (!schema) return false
  const root = schema.refs[schema.uid]
  if (!root || root.meta.hidden) return false
  const visibleFields = (fields?: Readonly<Record<string, number>>) => fields
    && Object.values(fields).some(id => !schema.refs[id]?.meta.hidden)
  if (root.type === 'object') return !!visibleFields(root.dict)
  if (root.type !== 'intersect' || !root.list?.every(id => schema.refs[id]?.type === 'object')) return false
  return root.list.some(id => visibleFields(schema.refs[id].dict))
}

export function indexEntries(entries: readonly ConfigTreeEntry[]) {
  const children = new Map<string | null, ConfigTreeEntry[]>()
  const byId = new Map<string, ConfigTreeEntry>()
  for (const entry of entries) {
    byId.set(entry.id, entry)
    const siblings = children.get(entry.parent)
    if (siblings) siblings.push(entry)
    else children.set(entry.parent, [entry])
  }
  return { children, byId }
}

export function filterEntries(children: ReadonlyMap<string | null, ConfigTreeEntry[]>, query: string) {
  const visible = new Map<string | null, ConfigTreeEntry[]>()
  function visit(parent: string | null) {
    const matching = children.get(parent)?.filter((entry) => {
      const descendants = entry.isGroup && visit(entry.id)
      return descendants || [entry.label, entry.name, entry.id].some(value => value?.toLowerCase().includes(query))
    })
    if (!matching?.length) return false
    visible.set(parent, matching)
    return true
  }
  visit(null)
  return visible
}

export const pluginTones = {
  active: 'success',
  pending: 'warning',
  loading: 'warning',
  failed: 'danger',
  stopped: undefined,
} as const

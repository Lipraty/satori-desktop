import { randomUUID } from 'node:crypto'
import Group from '@cordisjs/group'
import { isRawValue, type SpecConfig } from '@cordisjs/spec'
import type { PluginImports } from './imports.ts'

export const groupName = '@cordisjs/group'

export interface ConfigDeclaration extends SpecConfig {
  /** Package that seeded this native Group. Not an instruction to seed it again. */
  package?: string
  /** Import parent of a package-supplied member; absent on project additions. */
  from?: string
}

export function nested({ name, config }: ConfigDeclaration): ConfigDeclaration[] | undefined {
  return name === groupName && isRawValue(config) && Array.isArray(config.__rawValue) ? config.__rawValue : undefined
}

export function declaration(declarations: readonly ConfigDeclaration[], id: string): ConfigDeclaration | undefined {
  for (const entry of declarations) {
    if (entry.id === id) return entry
    const children = nested(entry)
    const child = children && declaration(children, id)
    if (child) return child
  }
}

function collectIds(entries: readonly ConfigDeclaration[], ids: Set<string>) {
  for (const entry of entries) {
    if (entry.id) ids.add(entry.id)
    const children = nested(entry)
    if (children) collectIds(children, ids)
  }
}

function freshId(ids: ReadonlySet<string>) {
  let id: string
  do id = randomUUID(); while (ids.has(id))
  return id
}

async function packageGroup(imports: PluginImports, entry: ConfigDeclaration, ids: Set<string>): Promise<ConfigDeclaration> {
  const { name } = entry
  const id = entry.id ?? freshId(ids)
  ids.add(id)
  const initial = await imports.groupInitial(name)

  async function members(source: ConfigDeclaration[], parent: string): Promise<ConfigDeclaration[]> {
    if ((await Group.Config['~standard'].validate(source)).issues) throw new Error('Invalid package group declarations.')
    const result: ConfigDeclaration[] = []
    for (const entry of source) {
      const preferred = `${parent}:${entry.id}`
      const id = ids.has(preferred) ? freshId(ids) : preferred
      ids.add(id)
      const children = nested(entry)
      if (entry.name === groupName) {
        if (!children) throw new Error('Expected a native Group with a raw member array.')
        result.push({ ...entry, id, config: { __rawValue: await members(children, id) } })
      } else {
        result.push({ ...entry, id, from: name })
      }
    }
    return result
  }

  return { ...entry, id, name: groupName, package: name, config: { __rawValue: await members(initial, id) } }
}

export async function addPackageGroup(imports: PluginImports, entry: ConfigDeclaration, entries: readonly ConfigDeclaration[]) {
  const ids = new Set<string>()
  collectIds(entries, ids)
  return packageGroup(imports, entry, ids)
}

/** Promote only unexpanded package declarations; a saved native Group (including []) is authoritative. */
export async function initializeGroups(entries: ConfigDeclaration[], imports: PluginImports): Promise<ConfigDeclaration[]> {
  const ids = new Set<string>()
  collectIds(entries, ids)

  async function visit(entries: ConfigDeclaration[]): Promise<ConfigDeclaration[]> {
    let result = entries
    for (const [index, entry] of entries.entries()) {
      const children = nested(entry)
      let next = entry
      if (children) {
        const expanded = await visit(children)
        if (expanded !== children) next = { ...entry, config: { __rawValue: expanded } }
      } else if (!entry.from && entry.name !== groupName && (await imports.describe(entry.name))?.group) {
        if (entry.config != null) throw new Error('Package group declarations cannot override their initial members.')
        next = await packageGroup(imports, entry, ids)
      }
      if (next !== entry) {
        if (result === entries) result = entries.slice()
        result[index] = next
      }
    }
    return result
  }

  return visit(entries)
}

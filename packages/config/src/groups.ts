import { isRawValue, type SpecConfig } from '@cordisjs/spec'

export const groupName = '@cordisjs/group'

export function nested({ name, config }: SpecConfig): SpecConfig[] | undefined {
  return name === groupName && isRawValue(config) && Array.isArray(config.__rawValue) ? config.__rawValue : undefined
}

export function treeIndex(entries: readonly SpecConfig[], parent: string | null = null, index = {
  byId: new Map<string, SpecConfig>(), parents: new Map<string, string | null>(),
}) {
  for (const entry of entries) {
    const children = nested(entry)
    const id = entry.id!
    index.byId.set(id, entry)
    index.parents.set(id, parent)
    if (children) treeIndex(children, id, index)
  }
  return index
}

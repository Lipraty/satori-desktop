import { apply, DeltaState, type Delta, type Mutation } from '@cordisjs/muon'
import { copyOutput } from './wire.ts'

function valid(delta: Delta, { path, kind }: Mutation): boolean {
  if (!delta || typeof delta !== 'object' || Array.isArray(delta)
    || delta.p !== undefined && !Array.isArray(delta.p)
    || !path.every(key => typeof key === 'string' || Number.isSafeInteger(key))
    || !kind) return false
  switch (kind.type) {
    case 'replace':
      return kind.value !== undefined
    case 'append':
      return typeof kind.value === 'string' || Array.isArray(kind.value)
    case 'truncate':
      return Number.isSafeInteger(kind.count) && kind.count >= 0
    case 'delete':
      return delta.v === undefined
    case 'batch':
      return kind.items.every((item, index) => valid(delta.v[index], item))
  }
}

// Each frame resets Muon's path cursor. Copy incoming values for ownership.
// A batch may fail after applying earlier items, so replay it transactionally.
export function applyDelta<T>(value: T, delta: Delta): T {
  const owned = copyOutput(delta)
  const mutation = new DeltaState().load(owned)
  if (!valid(owned, mutation)) throw new Error('Invalid RPC delta.')
  const baseline = mutation.kind.type === 'batch' ? structuredClone(value) : value
  return apply(baseline, mutation)
}

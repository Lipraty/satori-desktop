import { apply, DeltaState, type Delta, type Mutation } from '@cordisjs/muon'

function safe({ path, kind }: Mutation): boolean {
  if (!kind || !path.every(key => typeof key === 'string'
    ? key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
    : Number.isSafeInteger(key) && key >= 0 && key < 0xffffffff)) return false
  if (kind.type === 'truncate') return Number.isSafeInteger(kind.count) && kind.count >= 0
  return kind.type !== 'batch' || kind.items.every(safe)
}

// Each frame resets Muon's path cursor. Never apply values shared by multiple
// independent receivers (including a fan-out across the same local transport).
export function applyDelta<T>(value: T, delta: Delta): T {
  const mutation = new DeltaState().load(structuredClone(delta))
  if (!safe(mutation)) throw new Error('Invalid RPC delta.')
  return apply(value, mutation)
}

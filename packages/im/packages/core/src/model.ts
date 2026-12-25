import { deserialize, serialize } from 'node:v8'
import type { Database, Tables } from '@cordisjs/database'
import { dict, difference, type Fields, type Key, type Observation, Point, projectEvent, type Schema, SpanZ, type Value } from './span.ts'

declare module '@cordisjs/database' {
  interface Tables {
    im_resource: {
      uid: number
      kind: string
      scope: string | null
      parent: number | null
      key: ArrayBuffer
      head: ArrayBuffer
      body?: ArrayBuffer
    }
    im_event: {
      uid: number
      owner: number | null
      slice: ArrayBuffer
    }
  }
}

const primary = { primary: 'uid', autoInc: true } as const

export function defineTables(db: Database) {
  db.extend('im_resource', {
    uid: 'unsigned', kind: 'string', key: 'binary', head: 'binary',
    scope: { type: 'string', nullable: true },
    parent: { type: 'unsigned', nullable: true },
    body: { type: 'binary', nullable: true, initial: undefined },
  }, primary)
  db.extend('im_event', {
    uid: 'unsigned', owner: { type: 'unsigned', nullable: true }, slice: 'binary',
  }, primary)
}

// References are separate from scalar values: a platform object containing an id is not a link.
type Image = [Fields, [string, number | number[]][]]
type ValueImage = Omit<Value, 'fields' | 'cold'> & { fields: Image }
type History = { event?: Observation<number>, changes: [number, ValueImage | null][] }

function pack(value: Fields, uid: (row: Point) => number): Image {
  const fields = dict(), links: Image[1] = []
  for (const [key, item] of Object.entries(value)) {
    if (item instanceof Point) links.push([key, uid(item)])
    else if (Array.isArray(item) && item[0] instanceof Point) links.push([key, item.map(uid)])
    else fields[key] = item
  }
  return [fields, links]
}

function unpack([fields, links]: Image, points: Map<number, Point>) {
  const result = dict(fields)
  for (const [key, link] of links) {
    result[key] = Array.isArray(link) ? link.map(uid => points.get(uid)) : points.get(link)
  }
  return result
}

function mapSources<T, U>({ fields, sources }: Observation<T>, map: (value: T) => U): Observation<U> {
  return { fields, sources: new Map([...sources].map(([target, source]) => [target, map(source)])) }
}

// Binary columns preserve bigint, missing fields and explicit null independently.
function dump(value: unknown) {
  const buffer = serialize(value)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

function load<T>(buffer: ArrayBuffer): T {
  return deserialize(new Uint8Array(buffer))
}

function split(row: Point, value: Value) {
  const { fields, cold: _, ...metadata } = value
  if (!row.span.definition.order) return { head: { ...metadata, fields }, body: undefined }
  const head = dict(), body = dict()
  for (const [field, item] of Object.entries(fields)) {
    if (row.indexed(field)) head[field] = item
    else body[field] = item
  }
  return { head: { ...metadata, fields: head }, body }
}

function complete(value: Value, body: Fields) {
  const { fields, cold: _, ...metadata } = value
  return { ...metadata, fields: dict(body, fields) }
}

async function bodies(db: Database, uids: number[]) {
  const result = new Map<number, Fields>()
  if (uids.length) {
    const rows = await db.get('im_resource', { uid: uids }, ['uid', 'body'])
    for (const { uid, body } of rows) result.set(uid, load(body!))
  }
  return result
}

// Scope parents precede children. Restore all identities before resolving outgoing links.
async function readHeads(db: Database, space: SpanZ) {
  const records = await db.select('im_resource').orderBy('uid').execute(['uid', 'kind', 'scope', 'parent', 'key', 'head'])
  const points = new Map<number, Point>()
  for (const { uid, kind, scope, parent, key } of records) {
    const span = space.span(kind, scope ?? points.get(parent!)!)
    const point = new Point(span, load<Key>(key))
    point.uid = uid
    points.set(uid, point)
    span.delete(point.key)
    span.set(point.key, point)
  }
  for (const { uid, head } of records) {
    const row = points.get(uid)!
    const { fields, ...metadata } = load<ValueImage>(head)
    row.value = { ...metadata, fields: unpack(fields, points) }
    if (row.span.definition.order) row.value.cold = true
  }
  return points
}

export async function restore(db: Database, schema: Schema) {
  const space = new SpanZ(schema, async rows => {
    const values = rows.map(row => row.value)
    const data = await db.transact(tx => bodies(tx, rows.map(row => row.uid!)))
    for (const [i, row] of rows.entries()) {
      if (row.value === values[i]) row.value = complete(row.value, data.get(row.uid!)!)
    }
  })
  await db.transact(tx => readHeads(tx, space))
  for (const spans of space.spans.values()) for (const span of spans.values()) {
    if (span.definition.order) span.restore()
  }
  return space
}

// Freeze the pending prefix and its heads before yielding. Later observations
// replace their heads, never the values referenced by this transaction.
export async function persist(db: Database, space: SpanZ) {
  const { pending } = space
  const end = pending.length
  if (!end) return
  const heads = new Map<Point, Value>()
  const missing: number[] = []
  for (const { before } of pending) for (const [row, old] of before) {
    if (heads.has(row)) continue
    heads.set(row, row.value)
    if (old && !(old instanceof Point) && old.cold) missing.push(row.uid!)
  }
  const assigned = new Map<Point, number>()
  const uid = (row: Point) => row.uid ?? assigned.get(row)!
  await db.transact(async tx => {
    const data = await bodies(tx, missing)
    const full = (row: Point, value: Value) => value.cold ? complete(value, data.get(row.uid!)!) : value
    // Allocate all new identities in birth order; outgoing links need not be acyclic.
    for (const row of heads.keys()) {
      if (row.uid !== undefined) continue
      const { kind, scope } = row.span
      const parent = typeof scope === 'string' ? { scope } : { parent: uid(scope) }
      const record = await tx.create('im_resource', { kind, ...parent, key: dump(row.key) })
      assigned.set(row, record.uid)
    }
    for (const [row, value] of heads) {
      const current = full(row, value)
      if (value.cold) heads.set(row, current)
      const { head, body } = split(row, current)
      await tx.set('im_resource', uid(row), {
        head: dump({ ...head, fields: pack(head.fields, uid) } satisfies ValueImage), body: body && dump(body),
      })
    }

    // Walk the frozen cuts backwards. The newer preimage is the older step's postimage.
    const history: Omit<Tables['im_event'], 'uid'>[] = []
    for (let i = end - 1; i >= 0; i--) {
      const { before: changes, event, owner } = pending[i]
      const inverse: History['changes'] = []
      for (const [row, before] of changes) {
        if (!before || before instanceof Point) {
          inverse.push([uid(row), null])
        } else {
          const prior = full(row, before)
          const { fields: old, ...previous } = prior
          const { fields: current, ...metadata } = heads.get(row)!
          const fields = difference(old, current)
          const patch = difference(previous, metadata)
          if (Object.keys(fields).length || Object.keys(patch).length) {
            inverse.push([uid(row), { ...patch, fields: pack(fields, uid) }])
          }
          heads.set(row, prior)
        }
      }
      if (event || inverse.length) history.push({
        owner: owner ? uid(owner) : null,
        slice: dump({
          event: event && mapSources(event, uid),
          changes: inverse,
        } satisfies History),
      })
    }
    for (const record of history.reverse()) await tx.create('im_event', record)
  })
  for (const [row, id] of assigned) row.uid = id
  pending.splice(0, end)
  space.release(heads)
}

// The query path is finite even when the returned event cuts a cycle at a reference.
function matches(value: unknown, query: unknown, bindings: Map<object, Point>, missing: Set<number>): boolean {
  if (query === null || typeof query !== 'object') return query === value
  return value !== null && typeof value === 'object' && Object.entries(query).every(([key, part]) => {
    if (!(value instanceof Point) && Object.hasOwn(value, key)) return matches(Reflect.get(value, key), part, bindings, missing)
    const row = value instanceof Point ? value : bindings.get(value)
    if (!row) return false
    const field = row.field(key)
    if (field !== undefined) return matches(field, part, bindings, missing)
    if (!row.value.cold || row.indexed(key)) return false
    missing.add(row.uid!)
    return true
  })
}

// Undo all sources, including changes from other owners to shared resources.
// Cold heads hold inverse patches as overlays until a projected event needs their bodies.
export async function search(db: Database, schema: Schema, owner: number | null, query: object, next?: string, limit = 50,
  project: (event: Observation, rows: Iterable<Point>, bindings: Map<object, Point>) => Fields =
    (event, _, bindings) => projectEvent(event, true, bindings)): Promise<{ data: Fields[], next?: string }> {
  return db.transact(async tx => {
    const points = await readHeads(tx, new SpanZ(schema))
    const hydrate = async (ids: Set<number>) => {
      for (const [id, body] of await bodies(tx, [...ids])) {
        const row = points.get(id)!
        row.value = complete(row.value, body)
      }
    }
    const data: Fields[] = []
    const cursor = next ? Number(next) : undefined
    let end: number | undefined
    while (true) {
      const records = await tx.select('im_event', end ? { uid: { $lt: end } } : {}).orderBy('uid', 'desc').limit(128).execute()
      if (!records.length) return { data }
      const missing = new Set<number>()
      const slices = records.map(({ uid, owner: source, slice }) => {
        const step = load<History>(slice)
        if (source !== owner || cursor !== undefined && uid >= cursor) step.event = undefined
        if (step.event) for (const [target, id] of step.event.sources) {
          const row = points.get(id)!
          if (row.value.cold && Object.keys(target).some(field => target[field] === undefined && !row.indexed(field))) missing.add(id)
        }
        return step
      })
      await hydrate(missing)
      for (const [i, { uid }] of records.entries()) {
        const { event, changes } = slices[i]
        if (event) {
          const bindings = new Map<object, Point>()
          const result = project(mapSources(event, id => points.get(id)!), points.values(), bindings)
          missing.clear()
          if (matches(result, query, bindings, missing)) {
            if (missing.size) await hydrate(missing)
            if (!missing.size || matches(result, query, bindings, missing)) data.push(result)
          }
          if (data.length === limit) return { data, next: String(uid) }
        }
        for (const [id, patch] of changes) {
          if (patch === null) points.delete(id)
          else {
            const { fields, ...metadata } = patch
            const { value } = points.get(id)!
            Object.assign(value, metadata)
            Object.assign(value.fields, unpack(fields, points))
          }
        }
        end = uid
      }
    }
  })
}

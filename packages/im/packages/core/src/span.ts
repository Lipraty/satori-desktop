import { isDeepStrictEqual } from 'node:util'
import { arrange, lowerBound, remove } from './sequence.ts'

export type Fields = Record<string, unknown>
export type Key = string | number | bigint
export type Action = 'open' | 'write' | 'close' | 'reference' | 'ignore'

export interface Definition {
  key: string
  scope?: string
  order?: readonly string[]
  links?: Record<string, string>
  wire?: {
    aliases?: readonly string[]
    inherit?: readonly string[]
    references?: readonly string[]
    eventLinks?: boolean
    hide?: readonly string[]
    defaults?: Record<string, string | number | boolean | null>
    expose?: Partial<Record<'uid' | 'seq' | 'syncFlag' | 'dead' | 'deleted', string>>
  }
}

export type Schema = Record<string, Definition>

// Roles may contribute facts without asserting that an event occurred.
export interface Input {
  domain: string
  time: number
  event?: Fields
  roles?: Fields
  owner?: string
  actions?: Record<string, Action>
  defaults?: Record<string, Action>
  addresses?: Record<string, Key>
  fragments?: { role: string, anchor?: Point, more?: boolean }[]
}

// Each target is an object in the evidence tree. Only values absent from the
// historical row remain literal; distinct occurrences can select different fields.
export interface Observation<T = Point> {
  fields: Fields
  sources: Map<Fields, T>
}

export interface Value {
  fields: Fields
  seq?: bigint
  syncFlag?: 0 | 1 | 2 | 3
  dead?: boolean
  deleted?: boolean
  cold?: true
}

export type Before = Map<Point, Value | Point | null>

// Protocol names are keys of a finite map, never inherited JS properties.
export function dict<T = unknown>(...values: (object | undefined)[]): Record<string, T> {
  return Object.assign(Object.create(null), ...values)
}

// An edge binds a lifetime, not a reusable key or a movable position.
export class Point {
  readonly span: Span
  readonly key: Key
  uid?: number
  value: Value

  constructor(span: Span, key: Key) {
    this.span = span
    this.key = key
    const { key: name, links, wire } = span.definition
    this.value = { fields: dict(wire?.defaults, { [name]: links?.[name] ? undefined : key }) }
  }

  get fields() {
    return this.value.fields
  }

  get timestamp() {
    for (const key of this.span.definition.order!) {
      const value = this.fields[key]
      if (typeof value === 'number') return value
    }
  }

  update(before: Before, patch: Partial<Value>) {
    if (!before.has(this)) before.set(this, this.value)
    this.value = { ...this.value, ...patch }
  }

  indexed(field: string) {
    const { key, links } = this.span.definition
    return field === key || !!links && Object.hasOwn(links, field)
  }

  // One authorized hop. Both projection and a finite query use the same live edges.
  field(name: string) {
    const { key, links, wire } = this.span.definition
    if (wire?.hide?.includes(name)) return
    for (const key in wire?.expose) {
      const attr = key as keyof typeof wire.expose
      if (wire.expose[attr] !== name) continue
      const value = attr === 'uid' ? this.uid : this.value[attr]
      return value !== undefined && (attr === 'uid' || attr === 'seq') ? String(value) : value
    }
    const raw = this.fields[name]
    const value = raw instanceof Point && raw.value.deleted ? undefined : raw
    // A composite key survives a missed or terminated edge, without following a new life.
    if (name === key && links?.[name] && value === undefined) {
      const address = (kind: string): Fields => {
        const { key, links, wire } = this.span.schema[kind]
        if (wire?.hide?.includes(key)) return {}
        return { [key]: links?.[key] ? address(links[key]) : this.key }
      }
      return address(links[name])
    }
    if (Array.isArray(value) && value[0] instanceof Point) return value.filter(item => !item.value.deleted)
    return value
  }
}

export interface Query {
  cursor?: Key
  side?: 'before' | 'after' | 'around'
  limit?: number
  reverse?: boolean
  filter?: Record<string, Key>
}

export class Span extends Map<Key, Point> {
  readonly kind: string
  readonly scope: string | Point
  readonly schema: Schema
  readonly time: Point[] = []
  window = new Set<Point>()
  anchor?: Point

  constructor(kind: string, scope: string | Point, schema: Schema) {
    super()
    this.kind = kind
    this.scope = scope
    this.schema = schema
  }

  get definition() {
    return this.schema[this.kind]
  }

  where(keys: Record<string, Key> = {}, page?: Point[]) {
    const { scope, links, order } = this.definition
    const selectors = Object.entries(keys).filter(([name]) => name !== scope && links?.[name])
    const source = page ?? (order ? this.time : [...this.values()])
    if (source === this.time && !selectors.length) return source
    const matches = (link: unknown, key: Key) => {
      if (!(link instanceof Point) || link.value.deleted || link.key !== key) return false
      for (let p = link.span.scope; p instanceof Point; p = p.span.scope) {
        if (Object.hasOwn(keys, p.span.kind) && (p.value.deleted || keys[p.span.kind] !== p.key)) return false
      }
      return true
    }
    return source.filter(row => row.span === this && !row.value.deleted && selectors.every(([field, key]) => {
      const link = row.fields[field]
      return Array.isArray(link) ? link.some(item => matches(item, key)) : matches(link, key)
    }))
  }

  select({ cursor, side = 'before', limit, reverse, filter }: Query, reached?: bigint) {
    const time = this.where(filter)
    if (!this.definition.order) {
      const start = cursor === undefined ? 0 : time.findIndex(row => row.key === cursor) + 1
      const end = start + (limit ?? time.length)
      const rows = time.slice(start, end)
      return { rows: reverse ? rows.reverse() : rows, next: end < time.length ? time[end - 1]?.key : undefined }
    }

    limit ??= 50
    if (cursor === undefined) side = 'before'
    const pivot = cursor === undefined ? undefined : BigInt(cursor)
    const boundary = pivot === undefined ? this.time.length : lowerBound(this.time, pivot)
    const cut = time === this.time ? boundary : pivot === undefined ? time.length : lowerBound(time, pivot)
    const split = cut + Number(side === 'after' && time[cut]?.value.seq === pivot)
    const half = Math.floor(limit / 2)
    const older = side === 'before' ? limit : side === 'after' ? 0 : Math.max(half, limit - (time.length - split))
    const newer = side === 'after' ? limit : side === 'before' ? 0 : Math.max(limit - half, limit - split)
    const start = Math.max(0, split - older), end = Math.min(time.length, split + newer)
    const rows = time.slice(start, end)

    // Check the physical paths actually scanned, including the cursor seam.
    const at = (i: number) => time === this.time ? i : lowerBound(this.time, time[i].value.seq!)
    // -1 and length are external gaps. The cursor itself need not be a point.
    const origin = boundary - Number(this.time[boundary]?.value.seq !== pivot)
    const left = !older ? origin : split < older ? -1 : at(start)
    const right = !newer ? boundary - Number(pivot === undefined)
      : split + newer > time.length ? this.time.length : at(end - 1)
    // Once this request has reached the cursor an older token cannot refresh its right side.
    let covered = this.time.length > 0 && (right < this.time.length || reached !== undefined && pivot !== undefined && reached <= pivot)
    for (let i = Math.min(right, this.time.length - 1); covered && i > left; i--) {
      const { dead, syncFlag } = this.time[i].value
      if (dead && (!newer || i <= origin || !i)) break
      if (syncFlag! & 1) covered = false
    }
    const before = start || rows[0]?.value.dead === false ? rows[0]?.value.seq : undefined
    const after = end < time.length ? rows.at(-1)?.value.seq : undefined
    if (reverse) rows.reverse()
    return { rows, covered, next: side === 'after' ? after : before, prev: side === 'after' ? before : after }
  }

  countAfter(cut: bigint) {
    return this.time.length - lowerBound(this.time, cut + 1n)
  }

  restore() {
    this.time.length = 0
    for (const row of this.values()) if (!row.value.deleted) this.time.push(row)
    this.time.sort((a, b) => a.value.seq! < b.value.seq! ? -1 : 1)
  }
}

export class SpanZ {
  readonly schema: Schema
  readonly spans = new Map<string | Point, Map<string, Span>>()
  readonly pending: { before: Before, owner?: Point, event?: Observation }[] = []
  private readonly names = new Map<string, string>()
  private readonly hydrate?: (rows: Point[]) => Promise<void>

  constructor(schema: Schema, hydrate?: (rows: Point[]) => Promise<void>) {
    this.schema = dict<Definition>()
    this.hydrate = hydrate
    for (const [kind, definition] of Object.entries(schema)) {
      const { wire, links } = definition
      this.schema[kind] = links ? { ...definition, links: dict<string>(links) } : definition
      this.names.set(kind, kind)
      for (const alias of wire?.aliases ?? []) this.names.set(alias, kind)
    }
  }

  resolve(kind: string, domain: string, keys: Record<string, Key>): Span | undefined {
    const parent = this.schema[kind].scope
    if (!parent) return this.span(kind, domain)
    const scope = this.resolve(parent, domain, keys)?.get(keys[parent])
    if (scope && !scope.value.deleted) return this.span(kind, scope)
  }

  span(kind: string, scope: string | Point) {
    let planes = this.spans.get(scope)
    if (!planes) this.spans.set(scope, planes = new Map())
    let span = planes.get(kind)
    if (!span) planes.set(kind, span = new Span(kind, scope, this.schema))
    return span
  }

  write(input: Input) {
    const { domain, addresses, time } = input
    const { schema, names } = this
    const before: Before = new Map()
    const { event: report = {}, roles } = structuredClone({ event: input.event, roles: input.roles })
    const actions = dict<Action>(input.actions), defaults = dict<Action>(input.defaults)

    // The same input object can occur under different parents. Each occurrence
    // gets its own lexical scope; an inherited one keeps its original binding.
    const occurrences = new Map<Fields, {
      kind: string, raw: Fields, outer: Fields, action?: Action, parent?: unknown, span?: Span, id?: Key
    }>()
    const collect = (kind: string, raw: unknown, outer: Fields, action?: Action): unknown => {
      if (action === 'ignore') return
      if (Array.isArray(raw)) return raw.map(value => collect(kind, value, outer, action))
      if (raw === null) return null
      if (typeof raw !== 'object') return
      if (occurrences.has(raw as Fields)) return raw
      const fields = dict(raw)
      occurrences.set(fields, { kind, raw: raw as Fields, outer, action })
      return fields
    }
    const outer = dict()
    const requested = new Map<Fields, Key>()
    for (const role in addresses) requested.set(outer[role] = {}, addresses[role])
    for (const [name, value] of Object.entries({ ...report, ...roles })) {
      const kind = names.get(name)
      if (!kind || value === undefined) continue
      outer[name] = collect(kind, value, outer, actions[name] ?? defaults[kind])
    }
    const target = (kind: string, name: string) => {
      const { scope, links } = schema[kind]
      return name === scope ? scope : links?.[name]
    }
    const permission = (kind: string, action: Action | undefined, name: string, to: string) =>
      action === 'reference' || schema[kind].wire?.references?.includes(name) ? 'reference' : defaults[to]
    // Only a declared role can shadow a role. A defining container also supplies its domain.
    const lookup = (fields: Fields, name: string, link?: string): unknown => {
      const source = occurrences.get(fields)
      const kind = link ?? name
      if (!source) return names.get(name) === kind || requested.has(fields[name] as Fields) ? fields[name] : undefined
      if (link === undefined && source.kind === kind) return fields
      if (target(source.kind, name) === kind && Object.hasOwn(source.raw, name) && source.raw[name] !== undefined) return fields[name]
      return lookup(source.outer, name, link)
    }
    for (const [fields, item] of occurrences) {
      const { kind, action } = item
      const { key, scope, wire } = schema[kind]
      const child = (name: string, to: string, value: unknown) =>
        collect(to, value, fields, permission(kind, action, name, to))
      const parent = scope && (fields[scope] === undefined ? lookup(item.outer, scope) : fields[scope])
      if (wire?.inherit && !requested.has(item.raw)) {
        const order = requested.size ? new Set([...Object.keys(addresses!), ...wire.inherit]) : wire.inherit
        for (const name of order) {
          if (fields[name] === undefined && wire.inherit.includes(name)) fields[name] = lookup(item.outer, name, target(kind, name))
        }
      }
      const shared = scope && fields[scope] === parent
      // The occurrence Map is a breadth-first traversal in input order.
      for (const name in fields) {
        const to = target(kind, name)
        if (to === undefined || action === 'reference' && name !== key && name !== scope) continue
        fields[name] = child(name, to, fields[name])
      }
      if (scope) item.parent = shared ? fields[scope] : child(scope, scope, parent)
    }

    // Only identity dependencies impose an order. A lookup sees the lifetime
    // established by the whole group, including later occurrences and rebirths.
    const point = (fields: unknown) => {
      const item = occurrences.get(fields as Fields)
      return item?.span?.get(item.id!)
    }
    // A native key is independent of the existence of any target lifetime.
    const identify = (fields: unknown): Key | undefined => {
      const item = occurrences.get(fields as Fields)
      if (!item) return
      const { key, links } = schema[item.kind]
      const part = (fields as Fields)[key]
      return item.id ??= requested.get(item.raw) ?? (links?.[key] ? identify(part) : part as Key)
    }
    const groups = Map.groupBy(occurrences, ([fields, item]) => {
      identify(fields)
      // A request alone grants nothing. Its consumer precedes it in the traversal.
      if (requested.has(item.raw)) {
        const source = occurrences.get(item.outer)!
        item.action = source.id === undefined || source.action === 'reference' || item.action === 'reference' ? 'reference' : 'write'
      }
      return item.kind
    })
    const bind = (kind: string) => {
      const group = groups.get(kind)
      if (!group) return
      groups.delete(kind)
      const { scope } = schema[kind]
      if (scope) bind(scope)
      for (const [, item] of group) {
        const parent = scope ? point(item.parent) : domain
        const { id } = item
        if (id === undefined) continue
        if (parent === undefined || parent instanceof Point && parent.value.deleted) continue
        const span = item.span = this.span(kind, parent)
        const prior = span.get(id)
        if (item.action === 'reference' || prior && !(prior.value.deleted && item.action === 'open')) continue
        const row = new Point(span, id)
        if (prior) span.delete(id)
        span.set(id, row)
        before.set(row, prior ?? null)
      }
    }
    for (const kind of groups.keys()) bind(kind)

    const targets = (items: unknown[]) => items.flatMap(item => point(item) ?? [])
    for (const [row, group] of Map.groupBy(occurrences, ([fields]) => point(fields))) {
      if (!row || row.value.deleted) continue
      const { links, scope } = row.span.definition
      let next: Fields | undefined, close = false
      for (const [fields, { action }] of group) {
        if (action === 'reference') continue
        close ||= action === 'close'
        for (const [key, raw] of Object.entries(fields)) {
          if (raw === undefined || key === scope && !links?.[key]) continue
          let value: unknown = raw
          if (raw !== null && links?.[key]) {
            if (Array.isArray(raw)) value = targets(raw)
            else if (occurrences.get(raw as Fields)?.id === undefined) continue
            else value = point(raw)
          }
          if (equal(row.fields[key], value)) continue
          next ??= dict(row.fields)
          next[key] = value
        }
      }
      if (next || close) row.update(before, { fields: next ?? row.fields, ...close && { deleted: true } })
    }

    const lists = new Map<string, Point[]>()
    const update = (row: Point, patch: Partial<Value>) => row.update(before, patch)
    try {
      // Capacity and adjacency are properties of the final cut, not of a
      // transient order in which the new and terminating roles were visited.
      const fresh = new Set<Point>()
      for (const row of before.keys()) {
        if (!row.span.definition.order) continue
        if (row.value.deleted && row.value.seq !== undefined) remove(row.span.time, row, update)
        if (!row.value.deleted && row.value.seq === undefined) fresh.add(row)
      }
      const parts: { rows: Point[], more?: boolean }[] = []
      for (const { role, anchor, more } of input.fragments ?? []) {
        const page = outer[role] as unknown[] | undefined
        const rows = page ? targets(page).filter(row => !row.value.deleted) : []
        lists.set(role, rows)
        const kind = names.get(role)!
        if (!page || !schema[kind].order) continue
        for (const row of rows) fresh.delete(row)
        if (!rows.length && anchor && !anchor.value.deleted && more === false) {
          const keys = dict<Key>(addresses)
          for (const name in outer) {
            const row = point(outer[name])
            if (row) keys[name] = row.key
          }
          if (this.resolve(kind, domain, keys) === anchor.span) update(anchor, { dead: true })
        }
        for (const [span, members] of Map.groupBy(new Set(rows), row => row.span)) {
          if (anchor?.span === span && !anchor.value.deleted && !members.includes(anchor)) members.push(anchor)
          parts.push({ rows: members, more })
        }
      }
      for (const row of fresh) parts.push({ rows: [row] })
      for (const [span, group] of Map.groupBy(parts, part => part.rows[0].span)) {
        arrange(span.time, group.map(part => part.rows), time, update)
        for (const { rows, more } of group) {
          if (more === undefined) continue
          const first = rows.reduce((a, b) => a.value.seq! < b.value.seq! ? a : b)
          for (const row of rows) if (row.value.dead && row !== first) update(row, { dead: false })
          if (first.value.dead !== !more) update(first, { dead: !more })
        }
      }
    } catch (error) {
      const touched = new Set<Span>()
      for (const [row, old] of before) {
        if (old && !(old instanceof Point)) row.value = old
        else {
          this.spans.delete(row)
          if (old) row.span.set(row.key, old)
          else row.span.delete(row.key)
        }
        if (row.span.definition.order) touched.add(row.span)
      }
      for (const span of touched) span.restore()
      throw error
    }

    const owner = input.owner ? point(outer[input.owner]) : undefined
    const event: Observation | undefined = input.event && { fields: dict(), sources: new Map() }
    if (event) {
      const evidence = (kind: string, raw: unknown, bound: unknown, action?: Action): unknown => {
        if (!raw || typeof raw !== 'object') return raw
        if (Array.isArray(raw)) return raw.map((item, i) => evidence(kind, item, (bound as unknown[])?.[i], action))
        const { key, scope, wire } = schema[kind]
        const row = point(bound)
        const result = dict()
        if (row) event.sources.set(result, row)
        for (const [name, value] of Object.entries(raw)) {
          if (value === undefined || wire?.hide?.includes(name) || action === 'reference' && name !== key && name !== scope) continue
          const to = target(kind, name)
          if (to !== undefined) {
            const child = name === scope ? occurrences.get(bound as Fields)?.parent : (bound as Fields)?.[name]
            result[name] = evidence(to, value, child, permission(kind, action, name, to))
          } else result[name] = row && equal(row.fields[name], value) ? undefined : value
        }
        return result
      }
      for (const [name, value] of Object.entries(report)) {
        if (value === undefined) continue
        const kind = names.get(name)
        event.fields[name] = kind ? evidence(kind, value, outer[name], actions[name] ?? defaults[kind]) : value
      }
    }
    if (before.size || event) this.pending.push({ before, owner, event })
    return { before, owner, event, lists }
  }

  // An independent demand may overlap the last list without replacing it.
  retain(anchors: Map<Span, Point | undefined>) {
    const previous = new Set<Point>()
    const missing: Point[] = []
    for (const [span, row] of anchors) {
      if (span.anchor && span.anchor !== row) previous.add(span.anchor)
      span.anchor = row
      if (row?.value.cold) missing.push(row)
    }
    this.release(previous)
    if (missing.length) return this.hydrate!(missing)
  }

  // Consume the old window, temporary load set or confirmed batch in place.
  release(rows: Set<Point> | Map<Point, Value>) {
    if (!this.hydrate) return
    for (const row of rows.keys()) {
      if (row.value.deleted) row.span.window.delete(row)
      if (!row.span.definition.order || row.span.anchor === row || row.span.window.has(row)) rows.delete(row)
    }
    for (const { before } of this.pending) {
      if (!rows.size) return
      if (before.size < rows.size) {
        for (const row of before.keys()) rows.delete(row)
      } else {
        for (const row of rows.keys()) if (before.has(row)) rows.delete(row)
      }
    }
    for (const row of rows.keys()) {
      const fields = dict()
      for (const key in row.fields) if (row.indexed(key)) fields[key] = row.fields[key]
      row.value = { ...row.value, fields, cold: true }
    }
  }

  // Collect dependencies during projection. A read that yielded must reselect.
  async query<T>(read: (get: (row: Point) => Fields, span?: Span) => T, select?: () => Span | undefined): Promise<T> {
    const loaded = new Set<Point>()
    try {
      while (true) {
        const span = select?.()
        const rows = span?.definition.order && new Set<Point>()
        const missing = new Set<Point>()
        const result = read(row => {
          rows?.add(row)
          return project(row, new Set(), missing)
        }, span)
        if (!missing.size) {
          if (span && rows) {
            const previous = span.window
            span.window = rows
            this.release(previous)
          }
          return result
        }
        for (const row of missing) loaded.add(row)
        await this.hydrate!([...missing])
      }
    } finally {
      this.release(loaded)
    }
  }

  get(select: () => Span | undefined, key: Key) {
    return this.query(get => {
      const row = select()?.get(key)
      if (!row || row.value.deleted) throw new Error('Resource not found')
      return get(row)
    })
  }

  list(select: () => Span | undefined, query: Query = {}) {
    return this.query((get, span) => {
      const { rows, next, prev } = span?.select(query) ?? { rows: [] }
      return { data: rows.map(get), next, prev }
    }, select)
  }
}

function equal(a: unknown, b: unknown) {
  if (a === b) return true
  if (a instanceof Point || b instanceof Point) return false
  if (Array.isArray(a) && a[0] instanceof Point) {
    return Array.isArray(b) && a.length === b.length && a.every((row, i) => row === b[i])
  }
  return isDeepStrictEqual(a, b)
}

export function difference(before: Fields, after: Fields) {
  const old = dict()
  for (const key in after) if (!equal(before[key], after[key])) old[key] = before[key]
  return old
}

// In an event, promotion exposes indexed links, not unobserved ordered bodies.
function project(row: Point, path: Set<Point> | null, missing?: Set<Point>, result: Fields = {}, bindings?: Map<object, Point>): Fields {
  const { order, wire, key } = row.span.definition
  // As with object spread, define data properties even for names with inherited setters.
  const put = (name: string, value: unknown) =>
    Object.defineProperty(result, name, { value, enumerable: true, writable: true, configurable: true })
  if (!row.value.deleted) bindings?.set(result, row)
  if (path?.has(row) || row.value.deleted) path = null
  if (path && row.value.cold) missing?.add(row)
  path?.add(row)
  const follow = (target: Point) => project(target, path, missing, {}, bindings)
  for (const name in row.fields) {
    if (!path && name !== key || Object.hasOwn(result, name) || !missing && order && !row.indexed(name)) continue
    const value = row.field(name)
    if (value === undefined) continue
    if (value instanceof Point) put(name, follow(value))
    else if (Array.isArray(value) && value[0] instanceof Point) put(name, value.map(follow))
    else put(name, typeof value === 'object' ? structuredClone(value) : value)
  }
  path?.delete(row)
  for (const field of Object.values(wire?.expose ?? {})) {
    const value = row.field(field)
    if (value !== undefined) put(field, value)
  }
  return result
}

// An own undefined slot is a column selection, not an omitted field or null.
// Clone the tree and its occurrence references together, preserving aliases.
export function projectEvent({ fields, sources }: Observation, promote = true, bindings?: Map<object, Point>) {
  const copy = structuredClone({ fields, targets: [...sources.keys()] })
  let index = 0
  for (const row of sources.values()) {
    const target = copy.targets[index++]
    for (const name in target) if (target[name] === undefined) target[name] = structuredClone(row.fields[name])
    if (promote && row.span.definition.wire?.eventLinks) project(row, new Set(), undefined, target, bindings)
  }
  return copy.fields
}

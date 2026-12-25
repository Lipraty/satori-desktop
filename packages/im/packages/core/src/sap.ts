import type { Universal as U } from '@satoriapp/protocol'
import type { Bot } from '@satorijs/core'
import type { Login } from './login.ts'
import { type Action, type Definition as Plane, dict, type Input } from './span.ts'

type Verb = 'create' | 'update' | 'delete' | 'reference' | 'ignore'
export interface Definition extends Plane {
  wire?: Plane['wire'] & {
    resource?: string
    actions?: Record<string, Verb>
    otherwise?: Verb
  }
}
export type Schema = Record<string, Definition>
export type Keys = Record<string, string>
export interface Query {
  next?: string
  direction?: U.Direction
  limit?: number
  order?: U.Order
}

const resources: Schema = {
  user: { key: 'id', wire: { resource: 'user', aliases: ['operator'] } },
  login: { key: 'user', links: { user: 'user' }, wire: { hide: ['uid'] } },
  guild: { key: 'id', wire: { resource: 'guild', actions: {
    'guild-added': 'create', 'guild-removed': 'delete', 'guild-request': 'ignore',
  } } },
  role: { key: 'id', scope: 'guild', wire: { resource: 'guild.role', actions: {
    'guild-role-created': 'create', 'guild-role-added': 'create', 'guild-role-deleted': 'delete',
  } } },
  member: { key: 'user', scope: 'guild', links: { user: 'user', roles: 'role' }, wire: {
    resource: 'guild.member', inherit: ['user'], actions: {
      'guild-member-added': 'create', 'guild-member-removed': 'delete', 'guild-member-deleted': 'delete', 'guild-member-request': 'ignore',
    },
  } },
  friend: { key: 'user', scope: 'login', links: { user: 'user' }, wire: {
    resource: 'friend', inherit: ['user'], actions: { 'friend-added': 'create', 'friend-request': 'ignore' },
  } },
  channel: { key: 'id', scope: 'login', links: { guild: 'guild' }, wire: {
    resource: 'channel', inherit: ['guild'], hide: ['guild'], actions: { 'channel-added': 'create' },
  } },
  message: { key: 'id', scope: 'channel', order: ['createdAt', 'timestamp'],
    links: { channel: 'channel', guild: 'guild', user: 'user', member: 'member' },
    wire: { resource: 'message', inherit: ['channel', 'guild', 'user'], otherwise: 'reference' },
  },
  conversation: { key: 'channel', scope: 'login', links: { login: 'login', channel: 'channel' }, wire: {
    inherit: ['login', 'channel'], hide: ['uid'], defaults: { pinned: false, hidden: true },
  } },
}

const actions: Record<Verb, Action> = {
  create: 'open', update: 'write', delete: 'close', reference: 'reference', ignore: 'ignore',
}

export function protocol(extra?: Schema) {
  const schema = dict<Definition>()
  const verbs = new Map<string, [string, Action]>()
  const defaults = dict<Action>()
  for (const [kind, plane] of Object.entries({ ...resources, ...extra })) {
    const { wire } = plane
    const expose = { uid: 'uid', deleted: 'deleted', ...plane.order && { seq: 'seq', syncFlag: 'syncFlag', dead: 'dead' } }
    schema[kind] = { ...plane, links: plane.links && dict<string>(plane.links), wire: { expose, eventLinks: true, ...wire } }
    if (wire?.otherwise) defaults[kind] = actions[wire.otherwise]
    verbs.set(`${kind}-created`, [kind, 'open'])
    verbs.set(`${kind}-updated`, [kind, 'write'])
    verbs.set(`${kind}-deleted`, [kind, 'close'])
    for (const [name, verb] of Object.entries(wire?.actions ?? {})) verbs.set(name, [kind, actions[verb]])
  }
  return { schema, verbs, defaults }
}

export function session(sap: ReturnType<typeof protocol>, input: U.Event) {
  const { _type, _data, id, ...fields } = input as U.Event & { _type?: string, _data?: unknown, id?: number }
  const event = dict(fields)
  const roles = dict()
  const actions = dict<Action>()
  const subject = sap.verbs.get(input.type)
  if (subject) {
    const [kind, action] = subject
    const { wire, key, links } = sap.schema[kind]
    const name = event[kind] === undefined ? wire?.aliases?.find(role => event[role] !== undefined) ?? kind : kind
    if (links?.[key] && event[key] && event[name] === undefined && action !== 'ignore') roles[name] = {}
    actions[name] = action
  }
  // SP's outer Member describes its User, not an unrelated nested author.
  const { message, member, user } = input
  if (message && member && message.member === undefined && (!message.user || message.user.id === (member.user ?? user)?.id)) {
    roles.message = { ...message, member }
  }
  return { domain: input.platform, time: input.timestamp, event, roles, actions, defaults: sap.defaults, owner: 'login' } satisfies Input
}

export async function request<T>(bot: Bot, method: U.Method, keys: Keys, query: Query = {}) {
  // A local filter not sent to the adapter is not evidence about its response.
  const addresses = dict<string>()
  const args = method.fields.map(({ name }) => {
    if (!name.endsWith('_id')) return Reflect.get(query, name)
    const key = name.slice(0, -3)
    if (Object.hasOwn(keys, key)) addresses[key] = keys[key]
    return addresses[key]
  })
  const result: T = await Reflect.apply(Reflect.get(bot, method.name), bot, args)
  return { result, addresses }
}

// The same SP field table describes outbound adapter arguments and inbound IM reads.
export function reads(prototype: Login, schema: Schema, methods: Record<string, U.Method>) {
  for (const [kind, { key, links, wire }] of Object.entries(schema)) {
    if (!wire?.resource) continue
    for (const op of ['get', 'list']) {
      const method = methods[`${wire.resource}.${op}`]
      if (!method) continue
      Reflect.set(prototype, method.name, function (this: Login, ...args: unknown[]) {
        const keys = dict<string>(), query: Query = {}
        method.fields.forEach(({ name }, i) => {
          if (args[i] === undefined) return
          if (name.endsWith('_id')) keys[name.slice(0, -3)] = args[i] as string
          else Reflect.set(query, name, args[i])
        })
        return op === 'get' ? this.get(kind, keys[links?.[key] ?? kind], keys) : this.list(kind, keys, query)
      })
    }
  }
}

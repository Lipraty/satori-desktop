import type { Login } from '@satorijs/protocol'
import type { SapAction } from './actions.ts'
import { SapError } from './errors.ts'
import type { IdentifiedLogin, ImEvents } from './im.ts'

// Only SP/SAP fields cross the boundary. In particular, never enumerate a bot's
// user object, a provider's private metadata, or an arbitrary upstream error.
type Codec = (value: unknown, encode: boolean) => unknown
function invalid(): never { throw new SapError('unavailable') }
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
const text: Codec = value => typeof value === 'string' ? value : invalid()
const integer: Codec = value => Number.isSafeInteger(value) ? value : invalid()
const flag: Codec = value => typeof value === 'boolean' ? value : invalid()
const decimal: Codec = (value, encode) => {
  if (encode && typeof value === 'bigint') return String(value)
  if (typeof value !== 'string' || !/^\d{1,40}$/.test(value)) invalid()
  return encode ? value : BigInt(value)
}

function array(item: Codec): Codec {
  return (value, encode) => Array.isArray(value) ? value.map(entry => item(entry, encode)) : invalid()
}

function resource(fields: Record<string, Codec>, required: string[] = []): Codec {
  const keys = Object.entries(fields).map(([key, codec]) => ({
    key, wire: key.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase()), codec, required: required.includes(key),
  }))
  return (value, encode) => {
    if (!record(value)) invalid()
    const result: Record<string, unknown> = {}
    for (const { key, wire, codec, required } of keys) {
      const item = value[encode ? key : wire]
      if (item == null && !required) continue
      result[encode ? wire : key] = codec(item, encode)
    }
    return result
  }
}

const user = resource({ id: text, name: text, nick: text, avatar: text, discriminator: text, isBot: flag }, ['id'])
const loginFields = { sn: integer, adapter: text, platform: text, user, status: integer, features: array(text), hidden: flag }
const login = resource(loginFields, ['sn', 'adapter', 'status', 'features'])
const identity = resource(loginFields, ['platform', 'user', 'status'])
const channel = resource({ id: text, type: integer, name: text, parentId: text, position: integer }, ['id', 'type'])
const guild = resource({ id: text, name: text, avatar: text }, ['id'])
const role = resource({ id: text, name: text, color: integer, position: integer, hoist: flag, permissions: decimal, mentionable: flag }, ['id'])
const member = resource({ user, name: text, nick: text, title: text, avatar: text, joinedAt: integer, roles: array(role) })
const friend = resource({ user, nick: text })
const messageFields = { id: text, channel, guild, user, member, content: text, timestamp: integer, createdAt: integer, updatedAt: integer }
const message = resource({ ...messageFields, quote: resource(messageFields), uid: text, seq: text, channelId: text, syncFlag: integer, dead: flag },
  ['id', 'uid', 'seq', 'channelId', 'syncFlag', 'dead', 'user', 'content', 'createdAt'])
const conversation = resource({ login: identity, channel, conversation: resource({ pinned: flag }, ['pinned']), message, user, unreadCount: integer },
  ['login', 'channel', 'conversation', 'unreadCount'])
const logins = array(login)
const list = (item: Codec) => resource({ data: array(item), next: text }, ['data'])
const empty: Codec = value => value == null ? undefined : invalid()

const results: Record<Exclude<SapAction, 'upload.create'>, Codec> = {
  'login.list': (value, encode) => encode ? { data: logins(value, true) } : record(value) ? logins(value.data, false) : invalid(),
  'conversation.list': list(conversation),
  'conversation.pin': empty,
  'user.get': user,
  'friend.list': list(friend),
  'guild.get': guild,
  'guild.list': list(guild),
  'guild.member.get': member,
  'guild.member.list': list(member),
  'channel.get': channel,
  'channel.list': list(channel),
  'user.channel.create': channel,
  'message.create': array(message),
  'message.list': resource({ data: array(message), next: text, prev: text, error: text }, ['data']),
  'message.read': resource({ unreadCount: integer }, ['unreadCount']),
  'message.delete': empty,
  'message.hide': empty,
}

export function encodeResult(action: SapAction, value: unknown) {
  if (action === 'upload.create') invalid()
  return results[action](value, true)
}

export function decodeResult(action: SapAction, value: unknown) {
  if (action === 'upload.create') invalid()
  return results[action](value, false)
}

const accountLogins = array(identity)
export function encodeLogins(value: readonly IdentifiedLogin[]) { return accountLogins(value, true) }
export function decodeLogins(value: unknown) { return accountLogins(value, false) as IdentifiedLogin[] }

const loginEvent = resource({ login }, ['login'])
const promoted = { login: identity, channel, message, user, member, guild, operator: user, unreadCount: integer }
const messageEvent = resource(promoted, ['login', 'channel', 'message', 'user'])
const events: Record<keyof ImEvents, Codec> = {
  'login-added': loginEvent,
  'login-updated': loginEvent,
  'login-removed': loginEvent,
  'conversation-updated': conversation,
  'message-created': messageEvent,
  'message-updated': messageEvent,
  'message-read': resource(promoted, ['login', 'channel', 'message', 'user', 'unreadCount']),
  'message-deleted': resource({ login: identity, channel, message: resource({ id: text, uid: text }, ['id', 'uid']), operator: user, unreadCount: integer },
    ['login', 'channel', 'message', 'unreadCount']),
}
export const imEventNames = Object.keys(events) as readonly (keyof ImEvents)[]

export function encodeEvent(type: keyof ImEvents, event: ImEvents[keyof ImEvents], sn: number) {
  return { type, sn, timestamp: Date.now(), ...events[type](event, true) as object }
}

export function decodeEvent(body: unknown) {
  if (!record(body) || typeof body.type !== 'string' || !Object.hasOwn(events, body.type)
    || typeof body.sn !== 'number' || !Number.isSafeInteger(body.sn) || body.sn < 1) invalid()
  const type = body.type as keyof ImEvents
  return { sn: body.sn, type, event: events[type](body, false) as ImEvents[keyof ImEvents] }
}

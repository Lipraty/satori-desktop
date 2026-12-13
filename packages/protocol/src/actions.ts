import type { Login } from '@satorijs/protocol'
import { SapError } from './errors.ts'
import type { ImMethods, LoginIdentity, LoginMethods, LoginSelector } from './im.ts'

// Keep the public action set explicit. An SP method or a new service property is not a network grant.
export const sapActions = {
  'login.list': { name: 'getLoginList', fields: [], required: 0 },
  'conversation.list': { name: 'getConversationList', fields: [], required: 0 },
  'conversation.pin': { name: 'pinConversation', fields: ['channel_id', 'pinned'], required: 2 },
  'user.get': { name: 'getUser', fields: ['user_id', 'guild_id'], required: 1 },
  'friend.list': { name: 'getFriendList', fields: ['next'], required: 0 },
  'guild.get': { name: 'getGuild', fields: ['guild_id'], required: 1 },
  'guild.list': { name: 'getGuildList', fields: ['next'], required: 0 },
  'guild.member.get': { name: 'getGuildMember', fields: ['guild_id', 'user_id'], required: 2 },
  'guild.member.list': { name: 'getGuildMemberList', fields: ['guild_id', 'next'], required: 1 },
  'channel.get': { name: 'getChannel', fields: ['channel_id', 'guild_id'], required: 1 },
  'channel.list': { name: 'getChannelList', fields: ['guild_id', 'next'], required: 1 },
  'user.channel.create': { name: 'createDirectChannel', fields: ['user_id', 'guild_id'], required: 1 },
  'upload.create': { name: 'createUpload', fields: [], required: 0 },
  'message.create': { name: 'createMessage', fields: ['channel_id', 'content'], required: 2 },
  'message.list': { name: 'getMessageList', fields: ['channel_id', 'next', 'direction', 'limit', 'order'], required: 1 },
  'message.read': { name: 'readMessage', fields: ['channel_id', 'seq'], required: 2 },
  'message.delete': { name: 'deleteMessage', fields: ['channel_id', 'message_id'], required: 2 },
  'message.hide': { name: 'hideMessage', fields: ['channel_id', 'message_id'], required: 2 },
} as const satisfies Record<string, { name: keyof ImMethods | keyof LoginMethods, fields: readonly string[], required: number }>

export type SapAction = keyof typeof sapActions

export function isSapAction(value: string): value is SapAction {
  return Object.hasOwn(sapActions, value)
}

export function sapArguments(action: SapAction, body: unknown): unknown[] {
  const { fields, required } = sapActions[action]
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => !(fields as readonly string[]).includes(key))) throw new SapError('invalid_request')
  return fields.map((field, i) => {
    const value: unknown = (body as Record<string, unknown>)[field]
    if (value === undefined && i >= required) return
    switch (field) {
      case 'limit': if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value; break
      case 'direction': if (value === 'before' || value === 'after' || value === 'around') return value; break
      case 'order': if (value === 'asc' || value === 'desc') return value; break
      case 'pinned': if (typeof value === 'boolean') return value; break
      case 'seq':
        if (typeof value !== 'string' || !/^\d{1,19}$/.test(value)) throw new SapError('invalid_cursor')
        return value
      default:
        if (typeof value === 'string' && (value || (action === 'channel.list' && field === 'guild_id'))) return value
    }
    throw new SapError('invalid_request')
  })
}

export function resolveLogin(selector: LoginSelector, logins: Iterable<Login>): LoginIdentity {
  if ('selfId' in selector) {
    if (selector.platform && selector.selfId) return { platform: selector.platform, selfId: selector.selfId }
  } else {
    if (selector.platform && selector.user?.id) return { platform: selector.platform, selfId: selector.user.id }
    for (const login of logins) {
      if (login.sn === selector.sn && login.platform && login.user?.id) return { platform: login.platform, selfId: login.user.id }
    }
  }
  throw new SapError('unknown_login')
}

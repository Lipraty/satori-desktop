import { camelCase, snakeCase, Universal as SP } from '@satorijs/core'

export const accountMethods = ['getLoginList', 'getConversationList'] as const

export function isAccount(name: string) {
  return accountMethods.some(method => name === method)
}

export function encode(value: unknown) {
  return JSON.stringify(SP.transformKey(value, snakeCase), (_, item) => typeof item === 'bigint' ? String(item) : item)
}

export function decode(text: string) {
  const value = SP.transformKey(JSON.parse(text), camelCase)
  // Only GuildRole.permissions is bigint. IDs, read positions and seq stay strings.
  function restore(data: any) {
    if (!data || typeof data !== 'object') return
    for (const key in data) {
      if (key === 'referrer' || key.startsWith('_')) continue
      if (key === 'permissions' && typeof data[key] === 'string') data[key] = BigInt(data[key])
      else restore(data[key])
    }
  }
  restore(value)
  return value
}

export function loopback(host: string) {
  return host === 'localhost' || host === '[::1]' || host === '::1' || /^(?:::ffff:)?127(?:\.\d{1,3}){3}$/.test(host)
}

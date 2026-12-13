import type { Message, User } from '@satoriapp/protocol'
import type { IncomingMessage } from '../persistence/store.ts'

export function incoming(message: Message, fallback?: User, timestamp?: number): IncomingMessage | undefined {
  const user = message.user ?? fallback
  if (typeof message.id !== 'string' || !message.id || typeof user?.id !== 'string') return
  return {
    id: message.id, user, content: message.content, member: message.member, guild: message.guild,
    createdAt: message.createdAt ?? message.timestamp ?? timestamp ?? Date.now(), updatedAt: message.updatedAt,
  }
}

import { SapError, SyncFlag, type ImMessage, type Message as Source } from '@satoriapp/protocol'

// A platform confirmation has an identity and a position before it has a local UID.
export interface Message extends Omit<ImMessage, 'seq' | 'uid'> {
  seq: bigint
  uid?: bigint
  live: boolean
}

export function observe(channelId: string, value: Source, seq: bigint, old?: Message, event?: { type?: string; timestamp?: number }): Message {
  const user = old?.user ?? value.user
  const createdAt = old?.createdAt ?? value.createdAt ?? value.timestamp ?? event?.timestamp
  if (!value.id || !user?.id || createdAt == null || !Number.isSafeInteger(createdAt)) throw new SapError('unavailable')
  const updatedAt = value.updatedAt ?? (event?.type === 'message-updated' ? event.timestamp : undefined)
  const edit = updatedAt != null && updatedAt >= (old?.updatedAt ?? 0)
  return {
    ...old,
    id: value.id, channelId, seq, user, createdAt,
    syncFlag: old?.syncFlag ?? SyncFlag.ISOLATED,
    dead: old?.dead ?? false,
    live: old?.live || event?.type === 'message-created',
    content: edit ? value.content ?? old?.content ?? '' : old?.content ?? value.content ?? '',
    ...(edit && { updatedAt }),
    ...(value.member && { member: { ...old?.member, ...value.member } }),
    ...(value.guild && { guild: { ...old?.guild, ...value.guild } }),
    ...(value.quote && { quote: value.quote }),
  }
}

// The public protocol uses decimal strings. A client must not mutate the live span.
export function expose({ uid, seq, live, ...message }: Message): ImMessage {
  if (uid == null) throw new SapError('unavailable')
  return { ...structuredClone(message), uid: String(uid), seq: String(seq) }
}

import type {} from '@satoriapp/im'
import { stream } from '@satoriapp/rpc'
import { SapError, transformKey, type Channel, type Friend, type ImMessage, type Login, type User, type Wire } from '@satoriapp/protocol'
import type { Context } from 'cordis'
import type { ChatMessage, ChatUser, PersonFriend, PersonLogin } from '../shared/protocol.ts'

export function projectUser({ id, name, nick, avatar, discriminator, isBot }: User): ChatUser {
  return { id, ...(name !== undefined && { name }), ...(nick !== undefined && { nick }),
    ...(avatar !== undefined && { avatar }), ...(discriminator !== undefined && { discriminator }),
    ...(isBot !== undefined && { is_bot: isBot }) }
}

export function projectLogin({ sn, adapter, user, platform, hidden, status, features }: Login): PersonLogin {
  return { sn, adapter, status, features: [...features], ...(user && { user: projectUser(user) }),
    ...(platform !== undefined && { platform }), ...(hidden !== undefined && { hidden }) }
}

export function projectFriend({ user, nick }: Friend): PersonFriend {
  return { ...(user && { user: projectUser(user) }), ...(nick !== undefined && { nick }) }
}

export function projectMessage(message: ImMessage): ChatMessage {
  return {
    id: message.id, uid: message.uid, seq: message.seq, channel_id: message.channelId,
    created_at: message.createdAt, ...(message.updatedAt !== undefined && { updated_at: message.updatedAt }),
    user: projectUser(message.user), content: message.content, dead: message.dead, sync_flag: message.syncFlag,
  }
}

export function conversationId(platform: string, selfId: string, channelId: string) {
  return JSON.stringify([platform, selfId, channelId])
}

// Only initial reads may be repeated. A failed snapshot must not poison every
// subsequent action while the event connection is still healthy.
export function initialSnapshot(ctx: Context, load: () => Promise<void>) {
  let pending: Promise<void> | undefined
  let retry: NodeJS.Timeout | undefined
  let delay = 1000
  function ready(): Promise<void> {
    if (pending) return pending
    clearTimeout(retry)
    pending = load()
    void pending.catch(error => {
      pending = undefined
      if (!ctx.fiber.isRunning) return
      if (!(error instanceof SapError) || error.code !== 'unavailable') return ctx.logger.error(error)
      retry = setTimeout(ready, delay)
      retry.unref()
      delay = Math.min(delay * 2, 30_000)
    })
    return pending
  }
  ctx.effect(() => () => clearTimeout(retry))
  ready()
  return ready
}

// Subscribe before taking the initial snapshot. Changes observed while it is in
// flight win over the corresponding snapshot entries, including removals.
export function observeLogins(ctx: Context, publish: (logins: Login[]) => void) {
  const current = new Map<number, Login>()
  const touched = new Set<number>()
  let loading = true
  let stopped = false
  function changed(login: Login, removed = false) {
    if (loading) touched.add(login.sn)
    if (removed) current.delete(login.sn)
    else current.set(login.sn, login)
    publish([...current.values()])
  }
  ctx.on('im/login-added', ({ login }) => changed(login))
  ctx.on('im/login-updated', ({ login }) => changed(login))
  ctx.on('im/login-removed', ({ login }) => changed(login, true))
  ctx.effect(() => () => { stopped = true })
  return initialSnapshot(ctx, async () => {
    const logins = await ctx.im.getLoginList()
    if (stopped) return
    for (const login of logins) if (!touched.has(login.sn)) current.set(login.sn, login)
    loading = false
    touched.clear()
    publish([...current.values()])
  })
}

export function projection<T>(current: () => T) {
  const readers = new Set<(value: T) => void>()
  return {
    publish() {
      if (!readers.size) return
      const value = current()
      for (const reader of readers) reader(value)
    },
    read(ready: () => Promise<void>) {
      return async function* (params: { watch?: boolean } | undefined, signal: AbortSignal) {
        try {
          await ready()
        } catch (error) {
          // A watch can recover from an initial offline snapshot through the existing retry.
          if (!params?.watch || !(error instanceof SapError) || error.code !== 'unavailable') throw error
        }
        if (params?.watch) yield* stream<T>(signal, reader => {
          readers.add(reader)
          reader(current())
          return () => readers.delete(reader)
        })
        return current()
      }
    },
  }
}

export async function openDirect(ctx: Context, { login, body }: {
  login: { sn: number }, body: { user_id: string, guild_id?: string }
}) {
  const identity = (await ctx.im.getLoginList()).find(item => item.sn === login.sn)
  if (!identity?.platform || !identity.user) throw new Error('Unknown login.')
  const channel = await ctx.im.as(identity).createDirectChannel(body.user_id, body.guild_id)
  const { id, type, name, parentId, position } = channel
  const result: Wire<Channel> = transformKey({ id, type, ...(name !== undefined && { name }),
    ...(parentId !== undefined && { parentId }), ...(position !== undefined && { position }) } satisfies Channel,
    key => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`))
  return { body: result, conversation_id: conversationId(identity.platform, identity.user.id, channel.id) }
}

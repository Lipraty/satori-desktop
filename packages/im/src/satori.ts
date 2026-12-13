import { HttpError } from '@cordisjs/http'
import { pick, Universal as SP, type Session } from '@satorijs/core'
import { SapError, type ImMessage } from '@satoriapp/protocol'
import type { Login } from './account.ts'
import type IMServer from './index.ts'

export interface ImSession extends Partial<SP.Event> {
  type: string
  login: SP.Login
  timestamp: number
  result?: ImMessage
}
declare module 'cordis' {
  interface Events {
    'im/session'(event: ImSession): void
  }
}

export function user(value: SP.User) {
  return pick(value, ['id', 'name', 'nick', 'avatar', 'isBot', 'discriminator'])
}

export function translate(session: Session): ImSession {
  const event = session.toJSON()
  if (event.login.user) event.login.user = user(event.login.user)
  return pick(event, [
    'type',
    'timestamp',
    'login',
    'user',
    'channel',
    'member',
    'guild',
    'operator',
    'role',
    'friend',
    'message',
  ])
}

export async function invoke<K extends keyof SP.Methods>(
  login: Login,
  method: K,
  ...args: Parameters<SP.Methods[K]>
): Promise<Awaited<ReturnType<SP.Methods[K]>>> {
  const { source, revision } = login
  if (!login.im.ctx.fiber.isRunning) throw new SapError('unavailable')
  if (!source || source.status !== 1) throw new SapError('offline')
  if (!source[method]) throw new SapError('unsupported')
  try {
    const result = await Reflect.apply(source[method]!, source, args)
    if (revision !== login.revision && method !== 'createMessage' && method !== 'deleteMessage')
      throw new SapError('offline')
    return result
  } catch (error) {
    if (error instanceof SapError) throw error
    if (HttpError.is(error) && [404, 405, 501].includes(error.response?.status ?? 0))
      throw new SapError('unsupported')
    throw new SapError('unavailable')
  }
}

export function attach(im: IMServer) {
  const { ctx } = im
  const failed = () => {
    if (ctx.fiber.isRunning) ctx.logger.warn('Could not process a platform event.')
  }
  ctx.on('internal/session', async (session) => {
    const { bot, type } = session
    // A status setter can run before the adapter finishes assigning its identity.
    if (type.startsWith('login-') && type !== 'login-removed') await Promise.resolve()
    if (!ctx.fiber.isRunning || bot.ctx.satori.uid !== ctx.satori.uid || bot.platform === 'im') return
    if (type !== 'login-removed' && !ctx.bots.some((item) => item.sn === bot.sn)) return
    if (!type.startsWith('login-') && bot.sid !== session.sid) return
    await im.session(translate(session)).catch(failed)
  })
  for (const bot of ctx.bots) {
    if (bot.platform !== 'im') void im.session(translate(bot.session({ type: 'login-added' }))).catch(failed)
  }
}

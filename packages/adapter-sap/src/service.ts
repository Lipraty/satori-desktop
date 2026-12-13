import type {} from '@cordisjs/http'
import type { IM, LoginSelector } from '@satoriapp/im'
import {
  decodeError, decodeResult, parseInternalMediaPath, resolveLogin, sapActions, SapError,
  type ConversationEntry, type ImEvents, type ImMessage, type List, type Login, type LoginIdentity, type LoginMethods, type MediaResolver, type SapAction,
} from '@satoriapp/protocol'
import { normalize } from '@satorijs/element'
import { Context } from 'cordis'

type Hooks = { [K in keyof ImEvents as `im/${K}`]: (event: ImEvents[K]) => void }

const maxResponseBytes = 16 * 1024 * 1024
const maxErrorBytes = 64 * 1024

async function readJson(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.body) throw new SapError('unavailable')
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void response.body.cancel().catch(() => {})
    throw new SapError('unavailable')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        void reader.cancel().catch(() => {})
        throw new SapError('unavailable')
      }
      text += decoder.decode(value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    reader.releaseLock()
  }
}

function copyLogin(login: Login): Login {
  return { ...login, features: [...login.features], ...(login.user && { user: { ...login.user } }) }
}

function sameLogin(left: Login, right: Login) {
  if (left.platform && right.platform && left.user?.id && right.user?.id)
    return left.platform === right.platform && left.user.id === right.user.id
  return left.sn === right.sn
}

export class SapIM implements IM {
  private readonly ctx: Context
  private readonly api: URL
  private readonly token: string
  private readonly lifetime = new AbortController()
  private logins: Login[]
  private loginRevision = 0

  constructor(ctx: Context, api: URL, token: string, logins: Login[]) {
    this.ctx = ctx
    this.api = api
    this.token = token
    this.logins = logins.map(copyLogin)
  }

  // The receiver follows the same service isolation rule as Cordis Service.
  [Context.filter](ctx: Context) {
    return ctx[Context.isolate].im === this.ctx[Context.isolate].im
  }

  dispose() {
    this.lifetime.abort()
  }

  private requireLive() {
    if (this.lifetime.signal.aborted || !this.ctx.fiber.isRunning) throw new SapError('unavailable')
  }

  receive(type: keyof ImEvents, event: ImEvents[keyof ImEvents], dispatch = true) {
    if (this.lifetime.signal.aborted || !this.ctx.fiber.isRunning) return
    if (type === 'login-added' || type === 'login-updated' || type === 'login-removed') {
      const login = (event as ImEvents['login-added']).login
      this.loginRevision++
      let position = this.logins.findIndex(existing => sameLogin(existing, login))
      if (type === 'login-removed') {
        // A delayed removal for an old serial must not remove a replacement.
        if (position !== -1 && this.logins[position].sn === login.sn) this.logins.splice(position, 1)
      } else {
        if (position === -1) {
          position = this.logins.length
          this.logins.push(copyLogin(login))
        } else {
          this.logins[position] = copyLogin(login)
        }
        // A newly assigned serial supersedes any stale serial for another login.
        for (let index = this.logins.length - 1; index >= 0; index--) {
          if (index !== position && this.logins[index].sn === login.sn) {
            this.logins.splice(index, 1)
            if (index < position) position--
          }
        }
      }
    }
    if (dispatch) this.dispatch(type, event)
  }

  dispatch(type: keyof ImEvents, event: ImEvents[keyof ImEvents]) {
    if (this.lifetime.signal.aborted || !this.ctx.fiber.isRunning) return
    const name: keyof Hooks = `im/${type}`
    const args = [event] as Parameters<Hooks[keyof Hooks]>
    void this.ctx.parallel(this, name, ...args).catch(error => this.ctx.logger.error(error))
  }

  private headers(identity?: LoginIdentity): Record<string, string> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` }
    if (identity) {
      try {
        headers['Satori-Platform'] = encodeURIComponent(identity.platform)
        headers['Satori-User-ID'] = encodeURIComponent(identity.selfId)
      } catch {
        throw new SapError('invalid_request')
      }
    }
    return headers
  }

  private async request(action: SapAction, args: readonly unknown[], identity?: LoginIdentity, form?: FormData): Promise<unknown> {
    this.requireLive()
    const headers = this.headers(identity)
    let data: Record<string, unknown> | ReadableStream<Uint8Array> | null
    if (form) {
      // Keep FormData serialization and its boundary in the same Fetch implementation.
      const multipart = new Response(form)
      headers['Content-Type'] = multipart.headers.get('content-type')!
      data = multipart.body
    } else {
      data = {}
      for (const [index, field] of sapActions[action].fields.entries()) {
        if (args[index] !== undefined) data[field] = args[index]
      }
    }

    let response: Response
    try {
      response = await this.ctx.std.http(new URL(action, this.api), {
        method: 'POST', headers, data, redirect: 'error', signal: this.lifetime.signal,
      })
    } catch {
      throw new SapError('unavailable')
    }
    if (this.lifetime.signal.aborted || !this.ctx.fiber.isRunning) {
      void response.body?.cancel().catch(() => {})
      throw new SapError('unavailable')
    }
    if (!response.ok) {
      let body: unknown
      try { body = await readJson(response, maxErrorBytes) } catch { /* Decode only the safe error code. */ }
      this.requireLive()
      throw decodeError(body)
    }
    let result: unknown
    if (response.status !== 204) {
      try { result = await readJson(response, maxResponseBytes) } catch { throw new SapError('unavailable') }
    }
    this.requireLive()
    if (form) return result
    try { return decodeResult(action, result) } catch { throw new SapError('unavailable') }
  }

  async getLoginList() {
    const revision = this.loginRevision
    const logins = await this.request('login.list', []) as Login[]
    // Login events received during the request are newer than its snapshot.
    if (revision !== this.loginRevision) return this.logins.map(copyLogin)
    this.logins = logins.map(copyLogin)
    return logins
  }

  async getConversationList() {
    return await this.request('conversation.list', []) as List<ConversationEntry>
  }

  private async upload(identity: LoginIdentity, files: Blob[]) {
    this.requireLive()
    const form = new FormData()
    for (const [index, file] of files.entries()) form.append(`file${index}`, file)
    const result = await this.request('upload.create', [], identity, form)
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new SapError('unavailable')
    return files.map((_, index) => {
      const field = `file${index}`
      if (!Object.hasOwn(result, field) || typeof (result as Record<string, unknown>)[field] !== 'string')
        throw new SapError('unavailable')
      return (result as Record<string, string>)[field]
    })
  }

  as(selector: LoginSelector): LoginMethods {
    this.requireLive()
    const identity = resolveLogin(selector, this.logins)
    const call = <T>(action: SapAction, args: readonly unknown[]) => this.request(action, args, identity) as Promise<T>
    return {
      getUser: (...args) => call('user.get', args),
      getFriendList: (...args) => call('friend.list', args),
      getGuild: (...args) => call('guild.get', args),
      getGuildList: (...args) => call('guild.list', args),
      getGuildMember: (...args) => call('guild.member.get', args),
      getGuildMemberList: (...args) => call('guild.member.list', args),
      getChannel: (...args) => call('channel.get', args),
      getChannelList: (...args) => call('channel.list', args),
      createDirectChannel: (...args) => call('user.channel.create', args),
      createUpload: (...files) => this.upload(identity, files),
      createMessage: async (channelId, content) => {
        this.requireLive()
        const markup = normalize(content).join('')
        try {
          const messages = await call<ImMessage[]>('message.create', [channelId, markup])
          if (!messages.length) throw new SapError('send_unconfirmed')
          return messages
        } catch (error) {
          // Once dispatched, a lost response cannot establish whether the send committed.
          if (error instanceof SapError && error.code === 'unavailable') throw new SapError('send_unconfirmed')
          throw error
        }
      },
      getMessageList: (...args) => call('message.list', args),
      readMessage: (...args) => call('message.read', args),
      deleteMessage: (...args) => call('message.delete', args),
      hideMessage: (...args) => call('message.hide', args),
      pinConversation: (...args) => call('conversation.pin', args),
    }
  }

  readonly openMedia: MediaResolver = async (target, range, signal) => {
    this.requireLive()
    const path = `${target.platform}/${target.selfId}/${target.path}`
    if (!parseInternalMediaPath(`/media/internal/${path}`, target.search)) return
    const headers = this.headers()
    if (range !== undefined) headers.Range = range
    const combined = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal
    let response: Response
    try {
      response = await this.ctx.std.http(new URL(`internal/${path}${target.search}`, this.api), {
        method: 'GET', headers, redirect: 'error', signal: combined,
      })
    } catch {
      if (signal?.aborted) throw signal.reason
      throw new SapError('unavailable')
    }
    if (combined.aborted || !this.ctx.fiber.isRunning) {
      void response.body?.cancel().catch(() => {})
      if (signal?.aborted) throw signal.reason
      throw new SapError('unavailable')
    }
    if (response.status === 404) {
      void response.body?.cancel().catch(() => {})
      return
    }
    const contentRange = response.headers.get('content-range') ?? undefined
    return {
      type: 'stream', stream: response.body, status: response.status,
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
      ...(contentRange && { contentRange }),
    }
  }
}

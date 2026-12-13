import type {} from '@cordisjs/http'
import {
  Account, decodeError, decodeResult, parseInternalMediaPath, sapActions, SapError,
  type ConversationEntry, type IdentifiedLogin, type IM, type ImEvents, type ImHooks, type ImLogin, type ImMessage, type List, type Login,
  type LoginIdentity, type MediaResolver, type SapAction,
} from '@satoriapp/protocol'
import { normalize } from '@satorijs/element'
import { Context } from 'cordis'

const maxResponseBytes = 16 * 1024 * 1024
const maxErrorBytes = 64 * 1024

async function readJson(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.body) throw new SapError('unavailable')
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void response.body.cancel().catch(() => {})
    throw new SapError('unavailable')
  }
  let size = 0
  const bounded = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > maxBytes) throw new SapError('unavailable')
      controller.enqueue(chunk)
    },
  }))
  return new Response(bounded).json()
}

export function createMediaResolver(ctx: Context, api: URL, token: string, lifetime: AbortSignal): MediaResolver {
  return async (target, range, signal) => {
    if (lifetime.aborted || !ctx.fiber.isRunning) throw new SapError('unavailable')
    const path = `${target.platform}/${target.selfId}/${target.path}`
    if (!parseInternalMediaPath(`/media/internal/${path}`, target.search)) return
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
    if (range !== undefined) headers.Range = range
    const combined = signal ? AbortSignal.any([lifetime, signal]) : lifetime
    let response: Response
    try {
      response = await ctx.std.http(new URL(`internal/${path}${target.search}`, api), {
        method: 'GET', headers, redirect: 'error', signal: combined,
      })
    } catch {
      if (signal?.aborted) throw signal.reason
      throw new SapError('unavailable')
    }
    if (combined.aborted || !ctx.fiber.isRunning) {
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

export class SapIM implements IM {
  private readonly ctx: Context
  private readonly api: URL
  private readonly token: string
  private readonly lifetime = new AbortController()
  readonly account = new Account()
  private loginRevision = 0

  constructor(ctx: Context, api: URL, token: string, logins: IdentifiedLogin[]) {
    this.ctx = ctx
    this.api = api
    this.token = token
    for (const login of logins) this.bind(login)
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
      const previous = this.account.logins.find(item => item.sn === login.sn)
      const removed = type === 'login-removed'
      if (previous && (removed || previous.platform !== login.platform || previous.user.id !== login.user?.id)) {
        previous.status = 0
        delete previous.sn
      }
      if (!removed && login.platform && login.user) this.bind({ ...login, platform: login.platform, user: login.user })
    } else if (type === 'conversation-updated') {
      const entry = event as ConversationEntry
      entry.login = this.bind(entry.login, false)
    }
    if (dispatch) this.dispatch(type, event)
  }

  dispatch(type: keyof ImEvents, event: ImEvents[keyof ImEvents]) {
    if (this.lifetime.signal.aborted || !this.ctx.fiber.isRunning) return
    const name: keyof ImHooks = `im/${type}`
    const args = [event] as Parameters<ImHooks[keyof ImHooks]>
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
    if (revision !== this.loginRevision) return this.account.logins.flatMap(({ sn, adapter, platform, status, features, user, hidden }) =>
      sn == null || adapter == null || !features ? [] : [{ sn, adapter, platform, status, features: [...features], user: { ...user }, hidden }])
    return logins
  }

  async getConversationList() {
    const result = await this.request('conversation.list', []) as List<ConversationEntry>
    for (const entry of result.data) entry.login = this.bind(entry.login, false)
    return result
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

  private bind(value: IdentifiedLogin, update = true): ImLogin {
    const identity = { platform: value.platform, selfId: value.user.id }
    const sid = `${value.platform}:${value.user.id}` as const
    const existing = this.account.logins[sid]
    if (existing) return update ? Object.assign(existing, structuredClone(value)) : existing
    const login = { ...structuredClone(value), sid } as ImLogin
    for (const [name, action] of Object.entries(sapActions)) {
      if (name === 'login.list' || name === 'conversation.list') continue
      const value = name === 'message.create' ? this.send.bind(this, identity)
        : name === 'upload.create' ? (...files: Blob[]) => this.upload(identity, files)
        : (...args: unknown[]) => this.request(name as SapAction, args, identity)
      Object.defineProperty(login, action.name, { value })
    }
    return this.account.bind(login)
  }

  private async send(identity: LoginIdentity, channelId: string, content: Parameters<ImLogin['createMessage']>[1]) {
    this.requireLive()
    const markup = normalize(content).join('')
    try {
      const messages = await this.request('message.create', [channelId, markup], identity) as ImMessage[]
      if (!messages.length) throw new SapError('send_unconfirmed')
      return messages
    } catch (error) {
      if (error instanceof SapError && error.code === 'unavailable') throw new SapError('send_unconfirmed')
      throw error
    }
  }
}

import { type Http, HttpError } from '@cordisjs/http'
import type { Dict } from '@satorijs/core'
import type { ReadableStream as NodeStream } from 'node:stream/web'
import type { QQNTBot } from './bot.ts'
import type * as QQNT from './types.ts'

const source = Symbol('qqnt')
type Body = ReadableStream<Uint8Array> | NodeStream<Uint8Array>
type Routes = Dict<Partial<Record<'GET' | 'POST', keyof Internal & string>>>

// Native methods use the local Bot or Session as receiver. Core's remote _api
// calls are unbound; bridge locators and local operations must not cross it.
function local(internal: Internal) {
  if (!internal?.[source]) throw new HttpError('Local QQNT API', 'STATUS_ERROR', new Response(null, { status: 403 }))
  return internal[source]
}

export class Internal {
  readonly [source]: QQNTBot

  constructor(bot: QQNTBot) {
    this[source] = bot
  }

  static define(routes: Routes, preset?: Http.RequestConfig) {
    for (const [path, methods] of Object.entries(routes)) {
      for (const [method, name] of Object.entries(methods)) {
        Internal.prototype[name] = async function (this: Internal, ...args: unknown[]) {
          const { http, signal } = local(this)
          const url = path.replace(/\{[^}]+\}/g, key => {
            const value = args.shift()
            if (typeof value !== 'string') throw new Error(`Missing ${key} in ${path}`)
            return encodeURIComponent(value)
          })
          const [data] = args
          if (args.length > 1 || data !== undefined && (!data || typeof data !== 'object')) throw new Error(`Unexpected arguments for ${path}`)
          if (method === 'GET') return http.get(url, { ...preset, signal, params: data })
          return http.post(url, data, { ...preset, signal })
        }
      }
    }
  }

  getLoginQr() {
    const { http, signal } = local(this)
    return http('login/qrcode.png', { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
  }

  getAsset(kind: 'stickers' | 'files', locator: QQNT.MediaLocator | QQNT.StickerReference, range?: string | null, signal?: AbortSignal) {
    const bot = local(this)
    const http = range ? bot.http.extend({ headers: { range } }) : bot.http
    return http(`${kind}/asset`, { method: 'POST', data: locator, signal: signal ?? bot.signal })
  }

  getDirectUrl(locator: QQNT.MediaLocator, signal?: AbortSignal) {
    const bot = local(this)
    return bot.http.post<{ url: string; expiresAt: number }>('files/direct-url', locator, { signal: signal ?? bot.signal })
  }

  send(manifest: QQNT.SendManifest, body?: Body, signal?: AbortSignal) {
    const bot = local(this)
    const headers = { 'x-qqnt-manifest': Buffer.from(JSON.stringify(manifest)).toString('base64url') }
    const http: Http = bot.http.extend({ headers })
    return http.post<QQNT.Message>('messages', body, { signal: signal ?? bot.signal })
  }

  createFlashTransfer(manifest: QQNT.FlashTransferManifest, body?: Body) {
    const bot = local(this)
    const headers = { 'x-qqnt-flash-manifest': Buffer.from(JSON.stringify(manifest)).toString('base64url') }
    const http: Http = bot.http.extend({ headers })
    return http.post<QQNT.FlashTransferResult>('flash-transfers', body, { signal: bot.signal })
  }
}

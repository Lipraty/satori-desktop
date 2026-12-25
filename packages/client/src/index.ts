import { type Http, HttpError } from '@cordisjs/http'
import type { IM, LoginMethods } from '@satoriapp/im'
import { decode, encode, isAccount, loopback } from '@satoriapp/im/wire'
import { Universal as U } from '@satoriapp/protocol'
import { normalize } from '@satorijs/element'
import { Context, Service, symbols } from 'cordis'
import z from 'schemastery'

interface Config {
  baseUrl: string
  token: string
}

interface Login extends LoginMethods {}
class Login {
  readonly http: Http

  constructor(http: Http, platform: string, selfId: string) {
    this.http = http.extend({ headers: {
      'Satori-Platform': encodeURIComponent(platform),
      'Satori-User-ID': encodeURIComponent(selfId),
    } })
  }
}

interface Client extends IM {}
class Client extends Service {
  static inject = ['std:http']
  static Config = z.object({
    baseUrl: z.string().required(),
    token: z.string().role('secret').required(),
  })

  readonly http: Http
  private ready = false

  constructor(ctx: Context, { baseUrl, token }: Config) {
    super(ctx, 'im')
    const url = new URL(baseUrl)
    if (!token || url.username || url.password || url.search || url.hash) throw new Error('Invalid SAP configuration')
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback(url.hostname))) throw new Error('SAP requires HTTPS outside loopback')
    if (!url.pathname.endsWith('/')) url.pathname += '/'
    this.http = ctx.std.http.extend({ baseUrl: url.href, headers: { Authorization: `Bearer ${token}` } })
    const client = this
    ctx.on('http/fetch', async function (source, init, _, next) {
      if (source.protocol !== 'satori:' || init.method !== 'GET' && init.method !== 'HEAD') return next()
      // Cordis traces the HTTP receiver again for this listener. Match the original caller's IM realm.
      const caller = Reflect.get(this, symbols.original)[symbols.caller]
      if (!client[Context.filter](caller)) return next()
      const range = init.headers instanceof Headers && init.headers.get('range')
      const http: Http = range ? client.http.extend({ headers: { range } }) : client.http
      return http(`v1/internal/${source.pathname}${source.search}`, {
        method: init.method, signal: init.signal ?? undefined, redirect: 'error',
      })
    }, { prepend: true })
    this.connect(url, token)
  }

  login(platform: string, selfId: string) {
    return new Login(this.http, platform, selfId)
  }

  [Service.check]() {
    return this.ready
  }

  private connect(baseUrl: URL, token: string) {
    let retry: ReturnType<typeof setTimeout>, heartbeat: ReturnType<typeof setInterval>
    let stopped = false
    const open = () => {
      const socket = this.ctx.std.http.ws(new URL('v1/events', baseUrl))
      let sn: number | undefined
      let pending = false
      socket.addEventListener('open', () => {
        if (stopped) return
        socket.send(encode({ op: U.Opcode.IDENTIFY, body: { token } }))
        heartbeat = setInterval(() => {
          if (pending || sn === undefined) return socket.close(4000)
          pending = true
          socket.send(encode({ op: U.Opcode.PING, body: {} }))
        }, 10000)
      })
      socket.addEventListener('message', ({ data }) => {
        if (stopped || socket.readyState !== socket.OPEN) return
        let frame
        try {
          frame = decode(data)
        } catch {
          return socket.close(4000)
        }
        const { op, body } = frame ?? {}
        if (op === U.Opcode.PONG) pending = false
        if (op === U.Opcode.READY) {
          if (sn !== undefined || !Number.isSafeInteger(body?.sn)) return socket.close(4000)
          sn = body.sn
          this.ready = true
          this.ctx.reflect.notify(['im'])
        }
        if (op === U.Opcode.EVENT) {
          if (sn === undefined || body?.sn !== sn + 1) return socket.close(4000)
          sn = body.sn
          this.ctx.emit(this, 'im/event', body)
        }
      })
      socket.addEventListener('close', ({ code }) => {
        clearInterval(heartbeat)
        if (stopped) return
        this.ready = false
        this.ctx.reflect.notify(['im'])
        if (code === 4004) return this.ctx.logger.error('SAP authentication failed')
        retry = setTimeout(open, 5000)
      })
    }
    this.ctx.effect(() => {
      open()
      return () => {
        stopped = true
        clearInterval(heartbeat)
        clearTimeout(retry)
      }
    })
  }
}

for (const [key, { name, fields, isForm }] of Object.entries(U.Methods)) {
  const prototype = isAccount(name) ? Client.prototype : Login.prototype
  Reflect.set(prototype, name, async function (this: Client | Login, ...args: any[]) {
    let data: string | ReadableStream, type = 'application/json'
    if (isForm) {
      const form = new FormData()
      args.forEach((file, i) => form.append(`file${i}`, file))
      // Cordis uses its own undici; serialize with the Fetch implementation that owns the FormData.
      const multipart = new Response(form)
      type = multipart.headers.get('content-type')!
      data = multipart.body!
    } else {
      data = encode(Object.fromEntries(fields.map(({ name }, i) => [name, name === 'content' ? normalize(args[i]).join('') : args[i]])))
    }
    const http: Http = this.http.extend({ headers: { 'content-type': type } })
    const response = await http(`v1/${key}`, { method: 'POST', data, redirect: 'error' })
    if (!response.ok) throw new HttpError(response.statusText, 'STATUS_ERROR', response)
    if (response.status === 204) return
    const result = decode(await response.text())
    return isForm ? args.map((_, i) => result[`file${i}`]) : result
  })
}

export default Client

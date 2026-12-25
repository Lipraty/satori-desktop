import type { Request } from '@cordisjs/server'
import type {} from '@satoriapp/im'
import { decode, encode, isAccount, loopback } from '@satoriapp/im/wire'
import { Universal as U } from '@satoriapp/protocol'
import { defineComponent } from 'cordis'
import { camelCase } from 'cosmokit'
import z from 'schemastery'
import type { WebSocket } from 'ws'

interface Config {
  path?: string
  token: string
}

function secure(req: Request) {
  const { socket } = req._req
  return 'encrypted' in socket && socket.encrypted || loopback(socket.remoteAddress ?? '')
}

function error(status: number, message: string) {
  return Response.json({ code: status, message }, { status })
}

export default defineComponent({
  name: 'sap',
  inject: ['im', 'std:server', 'std:http'],
  Config: z.object({
    path: z.string().default('/sap'),
    token: z.string().role('secret').required(),
  }),
  apply(ctx, { path = '/sap', token }: Config) {
    if (!token) throw new Error('SAP token is required')
    const server = ctx.intercept('std:server', { path }).std.server
    const { im } = ctx
    const authorized = (req: Request) => secure(req) && req.headers.get('authorization') === `Bearer ${token}`

    async function login(headers: Headers) {
      const sn = headers.get('satori-login-sn')
      const platform = headers.get('satori-platform'), selfId = headers.get('satori-user-id')
      if (sn === null) {
        if (platform && selfId) return im.login(decodeURIComponent(platform), decodeURIComponent(selfId))
      } else if (platform === null && selfId === null) {
        const login = (await im.getLoginList()).data.find(login => String(login.sn) === sn)
        if (login?.platform && login.user) return im.login(login.platform, login.user.id)
      }
    }

    server.post('/v1/:name', async req => {
      if (!authorized(req)) return error(401, 'Unauthorized')
      const key = req.params.name
      if (!Object.hasOwn(U.Methods, key)) return error(404, 'Unknown method')
      const { name, fields, isForm } = U.Methods[key]
      const target = isAccount(name) ? im : await login(req.headers).catch(() => undefined)
      if (!target) return error(403, 'Invalid Login')
      let args: unknown[], files: string[] | undefined
      try {
        if (isForm) {
          const form = await req.formData()
          files = [...form.keys()]
          args = [...form.values()].map(file => typeof file === 'string' ? new Blob([file], { type: 'text/plain' }) : file)
        } else {
          const body = decode(await req.text())
          args = fields.map(field => body[camelCase(field.name)])
        }
      } catch {
        return error(400, 'Invalid request body')
      }
      try {
        const result = await Reflect.apply(Reflect.get(target, name), target, args)
        if (result === undefined) return new Response(null, { status: 204 })
        if (files) return Response.json(Object.fromEntries(files.map((key, i) => [key, (result as string[])[i]])))
        return new Response(encode(result), { headers: { 'content-type': 'application/json' } })
      } catch {
        return error(500, 'IM operation failed')
      }
    })

    // Capture the encoded path verbatim, including escaped slashes in media identifiers.
    server.all(/^\/v1\/internal\/(.+)$/, async req => {
      if (!authorized(req)) return error(401, 'Unauthorized')
      if (req.method !== 'GET' && req.method !== 'HEAD') return error(405, 'Method not allowed')
      const key = req.params[1]
      const [platform, selfId, first] = key.split('/')
      if (!platform || !selfId || !first || first === '_api') return error(404, 'Unknown media')
      try {
        im.login(platform, selfId)
      } catch {
        return error(404, 'Unknown Login')
      }
      const range = req.headers.get('range')
      const url = new URL(`satori:${key}`)
      url.search = req.query.toString()
      const source = await ctx.std.http(url, { headers: range ? { range } : {} })
        .catch((error: { response?: Response }) => error.response)
      if (!source) return error(502, 'Media unavailable')
      const headers = new Headers({ 'cache-control': 'no-store' })
      for (const name of ['content-type', 'content-length', 'accept-ranges', 'content-range']) {
        const value = source.headers.get(name)
        if (value && !(name === 'content-length' && source.headers.has('content-encoding'))) headers.set(name, value)
      }
      if (!source.ok) headers.delete('content-length')
      if (req.method === 'HEAD' || !source.ok) await source.body?.cancel()
      return new Response(source.ok && req.method === 'GET' ? source.body : null, { status: source.status, headers })
    })

    const ready = new WeakSet<WebSocket>()
    let sn = 0
    const route = server.ws('/v1/events', async (req, accept) => {
      const socket = await accept()
      if (!secure(req)) return socket.close(4004)
      const timeout = setTimeout(() => socket.close(4000), 10000)
      socket.once('close', () => clearTimeout(timeout))
      let identified = false
      socket.on('message', async data => {
        try {
          const { op, body } = JSON.parse(data.toString())
          if (identified && op === U.Opcode.PING) return socket.send(encode({ op: U.Opcode.PONG, body: {} }))
          if (op !== U.Opcode.IDENTIFY || identified) return socket.close(4000)
          if (body?.token !== token) return socket.close(4004)
          identified = true
          clearTimeout(timeout)
          const { data: logins } = await im.getLoginList()
          socket.send(encode({ op: U.Opcode.READY, body: { logins, sn } }))
          ready.add(socket)
        } catch {
          socket.close(4000)
        }
      })
    })
    ctx.on('im/event', event => {
      const frame = encode({ op: U.Opcode.EVENT, body: { ...event, sn: ++sn } })
      for (const socket of route.clients) if (ready.has(socket)) socket.send(frame)
    })
  },
})

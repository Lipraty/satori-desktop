import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { RpcInvoker } from '@satoriapp/rpc'
import { isLoopbackHost, requestOrigin } from '@satoriapp/rpc-http'

function isLocalAdmin(request: IncomingMessage, origin: URL | undefined) {
  const { headers, socket } = request
  return !!origin && isLoopbackHost(origin.hostname) && !!socket.remoteAddress && isLoopbackHost(socket.remoteAddress)
    && (headers.origin === undefined || headers.origin === origin.origin)
    && headers['sec-fetch-site'] !== 'cross-site'
    && !Object.keys(headers).some(key => key === 'forwarded' || key === 'via' || key === 'x-real-ip' || key.startsWith('x-forwarded-'))
}

export function serverPeer(token?: string) {
  if (token !== undefined && !/^[!-~]+$/.test(token)) throw new Error('Invalid remote account token.')
  const expected = token && Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, rpc: RpcInvoker) => {
    const origin = requestOrigin(request)
    const { authorization } = request.headers
    const address = request.socket.remoteAddress
    const secure = origin?.protocol === 'https:' || !!address && isLoopbackHost(address)
    const supplied = expected && secure && authorization && Buffer.from(authorization)
    const peer = {
      local: isLocalAdmin(request, origin),
      crossOrigin: request.headers.origin !== undefined && request.headers.origin !== origin?.origin,
      authenticated: !!expected && !!supplied && supplied.length === expected.length && timingSafeEqual(supplied, expected),
    }
    return {
      invoke: (route: string, payload?: unknown, controller?: AbortController) => rpc.invoke(route, payload, controller, peer),
      allowsEvent: (topic: string) => peer.local || (topic !== 'message-preview' && !/^config[.-]|\.login\./.test(topic)),
    }
  }
}

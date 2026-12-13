import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { AccountError, type AdapterPermissions } from '@satoriapp/network'
import type { RpcInvoker } from '@satoriapp/rpc'
import { isLoopbackHost, requestOrigin, RpcHttpError } from '@satoriapp/rpc-http'
import type { UiPluginSnapshot } from '@satoriapp/ui/server'
import type { Context } from 'cordis'

export interface RemoteAccountOptions {
  token: string
  adapters: AdapterPermissions
}

function isLocalAdmin(request: IncomingMessage, origin: URL | undefined) {
  const { headers, socket } = request
  return !!origin && isLoopbackHost(origin.hostname) && !!socket.remoteAddress && isLoopbackHost(socket.remoteAddress)
    && (headers.origin === undefined || headers.origin === origin.origin)
    && headers['sec-fetch-site'] !== 'cross-site'
    && !Object.keys(headers).some(key => key === 'forwarded' || key === 'via' || key === 'x-real-ip' || key.startsWith('x-forwarded-'))
}

function isPrivate(name: string) {
  return name.startsWith('config.') || name.startsWith('config-') || name.includes('.login.')
}

function localUiProjection(payload: unknown): UiPluginSnapshot {
  const { revision, entries } = payload as UiPluginSnapshot
  return { revision, entries: entries.map(({ id, name }) => ({ id, name })) }
}

function projectUiResult(result: unknown): unknown {
  if (result && typeof result === 'object') {
    if ('then' in result && typeof result.then === 'function') return Promise.resolve(result).then(projectUiResult)
    if ('next' in result && typeof result.next === 'function') {
      const iterator = result as AsyncIterator<unknown, unknown>
      return (async function* () {
        let done = false
        try {
          for (;;) {
            const step = await iterator.next()
            if (step.done) {
              done = true
              return step.value === undefined ? undefined : localUiProjection(step.value)
            }
            yield localUiProjection(step.value)
          }
        } finally {
          if (!done) await iterator.return?.()
        }
      })()
    }
  }
  return localUiProjection(result)
}

function projectCrossOriginEvent(topic: string, payload: unknown) {
  return topic === 'ui-entries-updated' ? localUiProjection(payload) : payload
}

export function serverPeer(ctx: Context, token?: string) {
  if (token !== undefined && !/^[!-~]+$/.test(token)) throw new Error('Invalid remote account token.')
  const expected = token && Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, rpc: RpcInvoker) => {
    const origin = requestOrigin(request)
    const local = isLocalAdmin(request, origin)
    const crossOrigin = request.headers.origin !== undefined && request.headers.origin !== origin?.origin
    return {
      invoke(route: string, payload?: unknown, controller?: AbortController) {
        if (route.startsWith('network.')) {
          const { authorization } = request.headers
          const address = request.socket.remoteAddress
          const secure = origin?.protocol === 'https:' || !!address && isLoopbackHost(address)
          const supplied = secure && authorization && Buffer.from(authorization)
          if (!expected || !supplied || supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
            throw new RpcHttpError(403, 'Account access is not authorized.')
          const accounts = ctx.get('networkAccounts')
          if (!accounts) throw new RpcHttpError(503, 'Account management is not available.')
          return accounts(route, payload, controller?.signal).catch((error: unknown) => {
            if (error instanceof AccountError) throw new RpcHttpError(error.status, error.message)
            throw new RpcHttpError(500, 'The account operation failed.')
          })
        }
        if (!local && isPrivate(route))
          throw new RpcHttpError(403, 'This operation requires local access.')
        const result = rpc.invoke(route, payload, controller)
        return crossOrigin && route === 'ui.entry.list' ? projectUiResult(result) : result
      },
      allowsEvent: (topic: string) => local || !isPrivate(topic),
      mapEvent: crossOrigin ? projectCrossOriginEvent : undefined,
    }
  }
}

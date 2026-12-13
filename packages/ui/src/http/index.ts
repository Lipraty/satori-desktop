import type {} from '@cordisjs/server'
import type { AdapterPermissions } from '@satoriapp/config'
import type { MediaResolver } from '@satoriapp/protocol'
import { resolveMedia } from '@satoriapp/protocol/media-node'
import RpcHttp from '@satoriapp/rpc-http'
import type { Context } from 'cordis'
import { webRoot, type UI } from '../index.ts'
import { createHttpHandler } from './http.ts'
import { serverPeer } from './peer.ts'

interface RemoteAccountOptions {
  token: string
  adapters: AdapterPermissions
}

export interface HttpOptions {
  corsOrigin?: string
  remoteAccounts?: RemoteAccountOptions
}

function accountGrant(): RemoteAccountOptions | undefined {
  const { SAD_ACCOUNT_TOKEN: token, SAD_ACCOUNT_ADAPTERS: rules } = process.env
  if (token === undefined && rules === undefined) return
  if (!token || !rules) throw new Error('Set both SAD_ACCOUNT_TOKEN and SAD_ACCOUNT_ADAPTERS to grant account access.')
  try {
    return { token, adapters: JSON.parse(rules) }
  } catch {
    throw new Error('Invalid SAD_ACCOUNT_ADAPTERS permissions.')
  }
}

export async function mountHttp(
  ctx: Context,
  ui: UI,
  { corsOrigin = process.env.SAD_CORS_ORIGIN, remoteAccounts = accountGrant() }: HttpOptions,
) {
  if (remoteAccounts) ctx.provide('accountPermissions', remoteAccounts.adapters)
  let media: { resolve: MediaResolver, signal: AbortSignal } | undefined
  ctx.inject(['im'], scope => {
    const lifetime = new AbortController()
    const active = media = {
      resolve: resolveMedia.bind(null, scope),
      signal: lifetime.signal,
    }
    return () => {
      if (media === active) media = undefined
      lifetime.abort()
    }
  })
  const { handle } = await createHttpHandler({
    staticDir: webRoot,
    asset: path => ui.asset(path),
    get mediaResolver() { return media?.resolve },
    get signal() { return media?.signal },
  })
  await ctx.use(RpcHttp, { corsOrigin, peer: serverPeer(remoteAccounts?.token) })
  // Registered routes (including SP and SAP) have priority over the SPA fallback.
  ctx.on('server/request', async (request, response) => {
    await handle(request._req, response._res)
    response.status = response._res.statusCode
  })
}

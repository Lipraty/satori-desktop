import type {} from '@cordisjs/server'
import type {} from '@satoriapp/im'
import RpcHttp from '@satoriapp/rpc-http'
import { webRoot } from '@satoriapp/ui/server'
import { defineComponent } from 'cordis'
import { createHttpHandler } from './http.ts'
import { serverPeer, type RemoteAccountOptions } from './peer.ts'

interface Config {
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

export default defineComponent({
  name: 'sad:web',
  inject: ['std:server', 'rpc', 'ui'],
  async apply(ctx, { corsOrigin = process.env.SAD_CORS_ORIGIN, remoteAccounts = accountGrant() }: Config = {}) {
    if (remoteAccounts) ctx.provide('accountPermissions', remoteAccounts.adapters)
    let media: AbortController | undefined
    ctx.inject(['im'], scope => {
      const lifetime = media = new AbortController()
      scope.effect(() => () => {
        if (media === lifetime) media = undefined
        lifetime.abort()
      })
    })
    const { handle } = await createHttpHandler({
      staticDir: webRoot,
      asset: path => ctx.ui.asset(path),
      mediaResolver: async (...args) => media && ctx.get('im')?.openMedia(...args),
      get signal() { return media?.signal },
    })
    await ctx.use(RpcHttp, { corsOrigin, peer: serverPeer(ctx, remoteAccounts?.token) })
    // Registered routes (including SP and SAP) have priority over the SPA fallback.
    ctx.on('server/request', async (request, response) => {
      await handle(request._req, response._res)
      response.status = response._res.statusCode
    })
  },
})

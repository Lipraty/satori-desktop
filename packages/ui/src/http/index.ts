import type {} from '@cordisjs/server'
import type { AdapterPermissions } from '@satoriapp/config'
import type { Context } from 'cordis'
import { webRoot, type UI } from '../index.ts'
import { createHttpHandler } from './http.ts'

interface RemoteAccountOptions {
  token: string
  adapters: AdapterPermissions
}

export interface HttpOptions {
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
  { remoteAccounts = accountGrant() }: HttpOptions,
) {
  if (remoteAccounts) ctx.provide('accountPermissions', remoteAccounts.adapters)
  const { handle } = await createHttpHandler({
    ctx,
    staticDir: webRoot,
    asset: path => ui.asset(path),
  })
  // Registered routes (including SP and SAP) have priority over the SPA fallback.
  ctx.on('server/request', async (request, response) => {
    await handle(request._req, response._res)
    response.status = response._res.statusCode
  })
}

import type { Context } from 'cordis'
import { AccountError } from './network/accounts.ts'
import type { ConfigTransactions } from './transactions.ts'

export function installConfigRpc(ctx: Context, api: ConfigTransactions) {
  const { rpc } = ctx
  rpc.handle('config.snapshot', (params, signal) => params?.watch ? api.watch(signal) : api.snapshot(), 'local')
  rpc.handle('config.create', api.create, 'local')
  rpc.handle('config.update', params => api.update(params), 'local')
  rpc.handle('config.remove', ({ id }) => api.remove(id), 'local')
  rpc.handle('config.reload', ({ id }) => api.reload(id), 'local')
}

export function installAccountRpc(ctx: Context) {
  for (const route of ['network.snapshot', 'network.create', 'network.update', 'network.remove', 'network.qr', 'network.qr.refresh']) {
    ctx.rpc.handle(route, async (payload, signal) => {
      try {
        return await ctx.networkAccounts(route, payload, signal)
      } catch (error) {
        const { RpcError } = await import('@satoriapp/rpc')
        if (error instanceof AccountError) throw new RpcError(error.status, error.message)
        throw new RpcError(500, 'The account operation failed.')
      }
    }, 'authenticated')
  }
}

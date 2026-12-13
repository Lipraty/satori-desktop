import type {} from '@satoriapp/ui/server'
import { defineComponent } from 'cordis'
import { createRemoteAccounts, type AdapterPermissions } from './accounts.ts'
import { projectAdapterLogins } from './logins.ts'

export { AccountError, type AdapterPermissions } from './accounts.ts'
export type { NetworkLoginQr } from './account-qr.ts'
export type { NetworkLogin } from '../shared/protocol.ts'

declare module 'cordis' {
  interface Context {
    accountPermissions: AdapterPermissions
    networkAccounts: ReturnType<typeof createRemoteAccounts>
  }
}

export default defineComponent({
  name: 'sad:network',
  apply(ctx) {
    ctx.inject(['rpc'], projectAdapterLogins)
    ctx.inject(['ui'], scope => {
      scope.ui.entry({
        name: 'network',
        dev: new URL('../ui/index.ts', import.meta.url),
        prod: new URL('../dist/index.js', import.meta.url),
      })
    })
    ctx.inject(['accountPermissions', 'configTree'], scope => {
      scope.provide('networkAccounts', createRemoteAccounts(scope, scope.accountPermissions))
    })
  },
})

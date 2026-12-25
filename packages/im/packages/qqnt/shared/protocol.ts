import type {} from '@satoriapp/rpc'

declare module '@satoriapp/rpc' {
  interface RpcRoutes {
    'qqnt.login.qr': (params: { id: string }) => Promise<{ dataUrl: string }>
    'qqnt.login.refresh': (params: { id: string }) => Promise<void>
  }
}

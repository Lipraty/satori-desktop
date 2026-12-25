import type {} from '@satoriapp/rpc'

export const labels = ['A', 'B', 'C'] as const
export type Suggestions = Record<typeof labels[number], string>

export function replyDeadline(self: string, sender?: string, createdAt?: number) {
  if (!sender || self === sender || !createdAt) return
  const now = Date.now()
  const expires = createdAt + 5 * 86_400_000
  if (createdAt <= now && now <= expires) return expires
}

declare module '@satoriapp/rpc' {
  interface RpcRoutes {
    'reply-suggestions.generate': (params: {
      platform: string, self_id: string, channel_id: string, seq: string
    }) => Promise<Suggestions | undefined>
  }
}

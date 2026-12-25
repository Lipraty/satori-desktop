import type { NetworkLogin } from '../../shared/protocol.ts'

export function loginName(login: NetworkLogin) {
  const { user } = login
  if (user?.name && user.name !== user.id) return user.name
  return login.native ? 'Me' : `${login.platform} #${login.sn}`
}

const statuses = ['Offline', 'Online', 'Connecting', 'Disconnecting', 'Reconnecting']

export function statusLabel(status: number) {
  return statuses[status] ?? `Status ${status}`
}

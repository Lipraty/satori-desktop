export const IM_STATUS_ROUTE = 'im.status'

export interface ImStatus {
  readonly sqliteVersion: string
}

export interface SadClient {
  status(): Promise<ImStatus>
}

export function parseImStatus(input: unknown): ImStatus {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new TypeError('Invalid IM status payload.')

  const sqliteVersion = Object.getOwnPropertyDescriptor(input, 'sqliteVersion')?.value
  if (typeof sqliteVersion !== 'string')
    throw new TypeError('Invalid IM status payload: sqliteVersion must be a string.')

  return { sqliteVersion }
}

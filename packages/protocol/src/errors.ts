const errors = {
  invalid_request: [400, 'Invalid IM request.'],
  unauthorized: [401, 'SAP authentication required.'],
  forbidden: [403, 'Operation not permitted.'],
  unknown_action: [404, 'Unknown action.'],
  unknown_login: [404, 'Unknown login.'],
  unknown_channel: [404, 'Unknown channel.'],
  unknown_message: [404, 'Unknown message sequence in this channel.'],
  invalid_cursor: [400, 'Invalid message cursor or sequence out of range.'],
  offline: [409, 'Login is offline.'],
  unsupported: [501, 'Operation not supported by this login.'],
  too_large: [413, 'Payload too large.'],
  unavailable: [503, 'IM service unavailable.'],
  send_unconfirmed: [502, 'The send could not be confirmed. Messages may already have been sent; check the conversation before retrying.'],
  internal: [500, 'IM operation failed.'],
} as const

export type SapErrorCode = keyof typeof errors

export class SapError extends Error {
  readonly code: SapErrorCode
  readonly status: number

  constructor(code: SapErrorCode, message?: string) {
    super(message ?? errors[code][1])
    this.name = 'SapError'
    this.code = code
    this.status = errors[code][0]
  }
}

// Only public error codes cross a trust boundary, never upstream text, request bodies or stacks.
export function sapError(error: unknown): SapError {
  if (error instanceof SapError) return new SapError(error.code)
  return new SapError('internal')
}

export function decodeError(body: unknown): SapError {
  const code = body && typeof body === 'object' && 'code' in body && body.code
  if (typeof code === 'string' && Object.hasOwn(errors, code)) return new SapError(code as SapErrorCode)
  return new SapError('unavailable')
}

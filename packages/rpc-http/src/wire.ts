export const MAX_METADATA_BYTES = 64 * 1024
export const MAX_FRAME_BYTES = 8 * 1024 * 1024
export const MAX_BINARY_BYTES = 64 * 1024 * 1024
export const MAX_MULTIPART_BYTES = MAX_BINARY_BYTES + 1024 * 1024
export const MAX_BINARIES = 32

export function checkJson(value: unknown) {
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol'
    || typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('RPC value is not JSON-compatible.')
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('RPC value is not JSON-compatible.')
  }
}

export function isLoopbackHost(host: string) {
  // The caller supplies a canonical URL hostname or a socket address.
  return host === 'localhost' || host === '[::1]' || host === '::1'
    || /^(?:::ffff:)?127(?:\.\d{1,3}){3}$/.test(host)
}

export const MAX_METADATA_BYTES = 64 * 1024
export const MAX_FRAME_BYTES = 8 * 1024 * 1024
export const MAX_BINARY_BYTES = 64 * 1024 * 1024
export const MAX_MULTIPART_BYTES = MAX_BINARY_BYTES + 1024 * 1024
export const MAX_BINARIES = 32

export function isLoopbackHost(host: string) {
  // The caller supplies a canonical URL hostname or a socket address.
  return host === 'localhost' || host === '[::1]' || host === '::1'
    || /^(?:::ffff:)?127(?:\.\d{1,3}){3}$/.test(host)
}

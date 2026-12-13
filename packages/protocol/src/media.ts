export interface InternalMediaTarget {
  platform: string
  selfId: string
  path: string
  search: string
  key: string
}

export interface MediaFileResult {
  type: 'file'
  filePath: string
  contentType: string
  size: number
  release(): void
}

export interface MediaStreamResult {
  type: 'stream'
  stream: ReadableStream<Uint8Array> | null
  contentType: string
  status: number
  contentRange?: string
}

export type MediaResult = MediaFileResult | MediaStreamResult

export type MediaResolver = (target: InternalMediaTarget, range?: string, signal?: AbortSignal) => Promise<MediaResult | undefined>

// Keep the original bytes: a URL parser would normalize dot segments before validation.
export function parseInternalMedia(input: string): InternalMediaTarget | undefined {
  const match = /^internal[:/](([^/?#]+)\/([^/?#]+)\/([^/?#][^?#]*))(\?[^#]*)?$/.exec(input)
  if (!match || /[\x00-\x1f\x7f]|%(?:25)*00/i.test(input)) return
  const [, target, platform, selfId, path, search = ''] = match
  if (/[ \\]|%(?:25)*(?:[01][\da-f]|2f|5c|7f)|(?:^|\/)(?:\.|%(?:25)*2e){1,2}(?:\/|$)/i.test(target)) return
  return { platform, selfId, path, search, key: `internal:${target}${search}` }
}

export function parseInternalMediaPath(pathname: string, search = '') {
  if (!pathname.startsWith('/media/internal/') || pathname.includes('?') || search && !search.startsWith('?')) return
  return parseInternalMedia(pathname.slice('/media/'.length) + search)
}

export function mediaHeaders(contentType: string): Record<string, string> {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
  }
}

export function mediaFileHeaders(contentType: string, size: number, rangeHeader?: string | null) {
  const headers = mediaHeaders(contentType)
  headers['Content-Length'] = String(size)
  headers['Accept-Ranges'] = 'bytes'
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader?.trim() ?? '')
  if (!match || (!match[1] && !match[2])) return { status: 200, headers }
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  if (start >= size || start > end) {
    headers['Content-Range'] = `bytes */${size}`
    headers['Content-Length'] = '0'
    return { status: 416, headers }
  }
  headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  headers['Content-Length'] = String(end - start + 1)
  return { status: 206, headers, range: { start, end } }
}

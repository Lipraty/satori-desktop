import { createReadStream, type ReadStream } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { mediaFileHeaders } from './media.ts'

function toWeb(stream: Readable): ReadableStream<Uint8Array> {
  return Readable.toWeb(stream, { strategy: { highWaterMark: 0 } }) as ReadableStream<Uint8Array>
}

function closeUnusedFile(source: string | FileHandle, onClose?: () => void) {
  if (typeof source === 'string') onClose?.()
  else void source.close().then(onClose, onClose)
}

/** A supplied file handle is owned by the response, even when construction fails. */
export function createFileResponse(source: string | FileHandle, contentType: string, size: number, rangeHeader?: string | null, head = false, onClose?: () => void, signal?: AbortSignal): Response {
  let file: ReadStream | undefined
  let empty: Response
  try {
    const { status, headers, range } = mediaFileHeaders(contentType, size, rangeHeader)
    if (head || status === 416) {
      empty = new Response(null, { status, headers })
    } else {
      const options = signal ? { ...range, signal } : range
      file = typeof source === 'string' ? createReadStream(source, options) : source.createReadStream(options)
      // EOF, errors, and Web cancellation all close the descriptor before eviction can run.
      if (onClose) file.once('close', onClose)
      return new Response(toWeb(file), { status, headers })
    }
  } catch (error) {
    if (file) file.destroy()
    else closeUnusedFile(source, onClose)
    throw error
  }
  closeUnusedFile(source, onClose)
  return empty
}

import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { sendJson as json } from '@satoriapp/rpc-http'

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

async function realpathIfPresent(path: string) {
  try {
    return await realpath(path)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))
      return undefined
    throw error
  }
}

export async function createStaticHandler(staticDir: string) {
  const root = await realpathIfPresent(staticDir)
  if (!root) return undefined
  const prefix = root.endsWith(sep) ? root : root + sep

  async function getStaticFile(name: string) {
    if (!name.startsWith(prefix)) return undefined
    const path = await realpathIfPresent(name)
    if (!path?.startsWith(prefix)) return undefined
    const info = await stat(path)
    if (info.isFile()) return { path, size: info.size }
  }

  return async (pathname: string, request: IncomingMessage, response: ServerResponse) => {
    let name: string
    try {
      name = decodeURIComponent(pathname)
      if (name.includes('\0')) throw new URIError()
    } catch {
      json(response, 400, { ok: false, error: 'Invalid request path.' })
      return true
    }
    const target = resolve(root, '.' + name)
    if (target === root || target.startsWith(prefix)) {
      const file = await getStaticFile(target) ?? (!extname(name) ? await getStaticFile(resolve(root, 'index.html')) : undefined)
      if (file) {
        response.writeHead(200, {
          'Content-Type': MIME_TYPES[extname(file.path)] ?? 'application/octet-stream',
          'Content-Length': file.size,
          'X-Content-Type-Options': 'nosniff',
        })
        if (request.method === 'HEAD') response.end()
        else await pipeline(createReadStream(file.path), response)
        return true
      }
    }
    return false
  }
}

export async function sendEntry(file: Response, request: IncomingMessage, response: ServerResponse) {
  const headers = Object.fromEntries(file.headers)
  headers['cross-origin-resource-policy'] = 'same-origin'
  headers['x-content-type-options'] = 'nosniff'
  response.writeHead(file.status, headers)
  if (request.method === 'HEAD' || !file.body) {
    await file.body?.cancel()
    response.end()
  } else {
    await pipeline(file.body, response)
  }
}

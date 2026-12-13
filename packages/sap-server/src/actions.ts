import type { Request } from '@cordisjs/server'
import type { IM } from '@satoriapp/im'
import {
  encodeResult, resolveLogin, sapActions, sapArguments, SapError,
  type LoginIdentity, type LoginMethods, type SapAction,
} from '@satoriapp/protocol'

const MAX_JSON_BYTES = 1024 * 1024
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024
const MAX_MULTIPART_BYTES = MAX_UPLOAD_BYTES + 1024 * 1024
const MAX_FILES = 32

export function drain(request: Request) {
  const body = request.body
  if (body && !body.locked) void body.pipeTo(new WritableStream()).catch(() => {})
  else request._req.resume()
}

async function readBody(request: Request, multipart: boolean): Promise<unknown> {
  const contentType = request.headers.get('content-type') ?? ''
  const mime = contentType.split(';', 1)[0].trim().toLowerCase()
  if (mime !== (multipart ? 'multipart/form-data' : 'application/json')) throw new SapError('invalid_request')
  const max = multipart ? MAX_MULTIPART_BYTES : MAX_JSON_BYTES
  if (Number(request.headers.get('content-length')) > max) throw new SapError('too_large')
  if (!request.body) throw new SapError('invalid_request')

  let size = 0
  let tooLarge = false
  const bounded = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > max) {
        tooLarge = true
        throw new SapError('too_large')
      }
      controller.enqueue(chunk)
    },
  }), { preventCancel: true })
  const input = new Response(bounded, { headers: { 'Content-Type': contentType } })
  try {
    return multipart ? await input.formData() : await input.json()
  } catch {
    throw new SapError(tooLarge ? 'too_large' : 'invalid_request')
  }
}

async function readFiles(request: Request): Promise<File[]> {
  const form = await readBody(request, true) as FormData
  const parts = new Map<number, File>()
  let size = 0
  for (const [name, value] of form) {
    const match = /^file(0|[1-9]\d*)$/.exec(name)
    if (!match || !(value instanceof File)) throw new SapError('invalid_request')
    const index = Number(match[1])
    if (!Number.isSafeInteger(index) || index >= MAX_FILES || parts.has(index)) throw new SapError('invalid_request')
    size += value.size
    if (size > MAX_UPLOAD_BYTES) throw new SapError('too_large')
    parts.set(index, value)
  }
  const files: File[] = []
  for (let index = 0; index < parts.size; index++) {
    const file = parts.get(index)
    if (!file) throw new SapError('invalid_request')
    files.push(file)
  }
  return files
}

function decodeHeader(value: string): string {
  try { return decodeURIComponent(value) } catch { throw new SapError('invalid_request') }
}

async function identity(request: Request, im: IM): Promise<LoginIdentity> {
  const platform = request.headers.get('satori-platform')
  const user = request.headers.get('satori-user-id')
  const serial = request.headers.get('satori-login-sn')
  if (platform !== null || user !== null) {
    if (platform === null || user === null || serial !== null) throw new SapError('invalid_request')
    const selector = { platform: decodeHeader(platform), selfId: decodeHeader(user) }
    if (!selector.platform || !selector.selfId) throw new SapError('invalid_request')
    // The pair is a durable identity even while the login is offline.
    return resolveLogin(selector, [])
  }
  if (serial === null) throw new SapError('invalid_request')
  const value = decodeHeader(serial)
  const sn = Number(value)
  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(sn)) throw new SapError('invalid_request')
  return resolveLogin({ sn }, await im.getLoginList())
}

export async function runAction(request: Request, im: IM, action: SapAction): Promise<unknown> {
  if (action === 'upload.create') {
    const files = await readFiles(request)
    const login = im.as(await identity(request, im))
    const urls = await login.createUpload(...files)
    if (!Array.isArray(urls) || urls.length !== files.length || urls.some(url => typeof url !== 'string'))
      throw new SapError('internal')
    return Object.fromEntries(urls.map((url, index) => [`file${index}`, url]))
  }

  const args = sapArguments(action, await readBody(request, false))
  if (action === 'login.list') return encodeResult(action, await im.getLoginList())
  if (action === 'conversation.list') return encodeResult(action, await im.getConversationList())
  const login = im.as(await identity(request, im))
  const method = sapActions[action].name as keyof LoginMethods
  const result = await Reflect.apply(login[method], login, args)
  return encodeResult(action, result)
}

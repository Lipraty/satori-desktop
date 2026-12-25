import { type Fs, FsError } from '@cordisjs/fs'
import { HttpError } from '@cordisjs/http'
import { Context } from 'cordis'
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import type { QQNTBot } from './bot.ts'
import type { MediaLocator, StickerReference } from './types.ts'

const temporaryKeys = new WeakMap<Context, Buffer>()

async function projectKey(fs: Fs) {
  const directory = 'qqnt/asset-key'
  if (!await fs.exists(directory)) {
    // Concurrent logins must publish exactly one complete project key.
    const temp = `qqnt/.asset-key-${randomBytes(16).toString('hex')}`
    await fs.mkdir(temp, { recursive: true })
    try {
      const key = randomBytes(32)
      await fs.file(`${temp}/key`).write(key, { exclusive: true, mode: 0o600 })
      try {
        await fs.rename(temp, directory)
        return key
      } catch (error) {
        if (!(error instanceof FsError) || !['AlreadyExists', 'DirectoryNotEmpty', 'Busy'].includes(error.code)) throw error
      }
    } finally {
      await fs.remove(temp, { recursive: true, force: true })
    }
  }
  const key = await fs.file(`${directory}/key`).bytes()
  if (key.byteLength !== 32) throw new Error('Invalid QQNT media key.')
  return key
}

async function mediaKey({ ctx, config }: QQNTBot) {
  if (config.mediaKey) return Buffer.from(config.mediaKey, 'hex')
  const fs = ctx.get('std:fs')
  if (fs) {
    try {
      return await projectKey(fs)
    } catch (error) {
      if (!(error instanceof FsError) || error.code !== 'NoProvider') throw error
    }
  }
  const root = ctx[Context.root]
  let key = temporaryKeys.get(root)
  if (!key) {
    ctx.logger.warn('No project filesystem or mediaKey. QQNT media URLs will expire on restart.')
    temporaryKeys.set(root, key = randomBytes(32))
  }
  return key
}

function cdn(url: string, locator: MediaLocator) {
  const target = URL.parse(url)
  if (!target || target.username || target.password || !['https:', 'http:'].includes(target.protocol)) return
  const host = target.hostname
  if (locator.avatarUrl || locator.avatarUin) {
    if (!host.endsWith('.qlogo.cn')) return
  } else if (locator.kind === 'image') {
    if (host !== 'multimedia.nt.qq.com.cn' && !host.endsWith('.qpic.cn')) return
  } else {
    if (host !== 'multimedia.nt.qq.com.cn' && !host.endsWith('.qq.com')) return
    if (target.protocol === 'http:' && (!target.port || target.port === '8080')) return target
  }
  if (target.port) return
  target.protocol = 'https:'
  return target
}

export class Assets {
  private readonly bot: QQNTBot
  private key!: Uint8Array
  private loading?: Promise<void>
  private urls = new Map<string, string>()

  constructor(bot: QQNTBot) {
    this.bot = bot
    bot.defineInternalRoute('/asset/:kind/:id', async ({ method, params, headers, signal }) => {
      if (method !== 'GET') return new Response(null, { status: 405 })
      const { kind, id } = params
      if (kind !== 'files' && kind !== 'stickers') return new Response(null, { status: 404 })
      await this.ready()
      let data: MediaLocator
      try {
        data = this.decode(kind, id)
      } catch {
        return new Response(null, { status: 404 })
      }
      const range = headers.get('range')
      const active = AbortSignal.any([signal, bot.signal])
      const remote = kind === 'files' && (data.avatarUrl || data.avatarUin
        || data.kind === 'image' && data.originImageUrl || data.kind === 'file' && data.fileUuid)
      if (!remote || data.filePath) {
        const response = await bot.internal.getAsset(kind, data, range, active)
        if (!remote || response.status !== 404) return response
        await response.body?.cancel()
      }
      // Resolve expiring URLs only on demand. Never send the bridge token to a CDN.
      try {
        const { url } = await bot.internal.getDirectUrl(data, active)
        const target = cdn(url, data)
        if (!target) return new Response(null, { status: 502 })
        return bot.ctx.std.http(target, { redirect: 'error', signal: active, headers: range ? { range } : {} })
      } catch (error) {
        if (!HttpError.is(error) || !error.response) throw error
        await error.response.body?.cancel()
        return new Response(null, { status: error.response.status })
      }
    })
  }

  ready() {
    return this.loading ??= mediaKey(this.bot).then(key => { this.key = key })
  }

  private loginKey() {
    return createHmac('sha256', this.key).update('qqnt/asset/v1\0').update(this.bot.selfId).digest()
  }

  private decode(kind: string, id: string) {
    const bytes = Buffer.from(id, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', this.loginKey(), bytes.subarray(0, 12), { authTagLength: 16 })
    decipher.setAAD(Buffer.from(kind))
    decipher.setAuthTag(bytes.subarray(12, 28))
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString())
  }

  sticker(src: string): StickerReference | undefined {
    const prefix = this.bot.getInternalUrl('/asset/stickers/')
    if (src.startsWith(prefix)) return this.decode('stickers', src.slice(prefix.length))
  }

  url(kind: 'files' | 'stickers', locator: object) {
    const body = JSON.stringify(locator)
    const key = `${this.bot.selfId}\0${kind}\0${body}`
    const cached = this.urls.get(key)
    if (cached) return cached
    // Persisted internal URLs carry IV, authentication tag and encrypted locator.
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.loginKey(), iv)
    cipher.setAAD(Buffer.from(kind))
    const encrypted = Buffer.concat([cipher.update(body), cipher.final()])
    const id = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
    const url = this.bot.getInternalUrl(`/asset/${kind}/${id}`)
    this.urls.set(key, url)
    if (this.urls.size > 4096) this.urls.delete(this.urls.keys().next().value!)
    return url
  }
}

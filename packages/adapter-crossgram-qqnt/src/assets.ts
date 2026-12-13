import { FsError, type Fs } from '@cordisjs/fs'
import { Buffer } from 'node:buffer'
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { Context } from 'cordis'
import type { CrossgramQqntBot } from './index.ts'
import type { BridgeTransport } from './bridge/transport.ts'

type AssetKind = 'files' | 'stickers'

const temporaryKeys = new WeakMap<Context, Buffer>()

async function projectKey(fs: Fs): Promise<Uint8Array> {
  const directory = 'qqnt/asset-key'
  const file = fs.file(`${directory}/key`)
  let key: Uint8Array
  try {
    key = await file.bytes()
  } catch (error) {
    if (!(error instanceof FsError) || error.code !== 'NotFound') throw error
    if (await fs.exists(directory)) {
      key = await file.bytes()
      if (key.byteLength !== 32) throw new Error('Invalid QQNT media key.')
      return key
    }
    await fs.mkdir('qqnt', { recursive: true })
    const temporary = `qqnt/.asset-key-${randomBytes(16).toString('hex')}`
    await fs.mkdir(temporary)
    try {
      const generated = randomBytes(32)
      await fs.file(`${temporary}/key`).write(generated, { exclusive: true, mode: 0o600 })
      try {
        // Publish a complete, non-empty directory without replacing another project's key.
        await fs.rename(temporary, directory)
        return generated
      } catch (error) {
        if (!(error instanceof FsError) || !['AlreadyExists', 'DirectoryNotEmpty', 'Busy'].includes(error.code)) throw error
      }
    } finally {
      await fs.remove(temporary, { recursive: true, force: true })
    }
    key = await file.bytes()
  }
  if (key.byteLength !== 32) throw new Error('Invalid QQNT media key.')
  return key
}

function assetKey(ctx: Context, mediaKey?: string): Promise<Uint8Array> | Uint8Array {
  if (mediaKey) return Buffer.from(mediaKey, 'hex')
  const fs = ctx.get('std:fs')
  if (fs) return projectKey(fs)
  const root = ctx[Context.root]
  let key = temporaryKeys.get(root)
  if (!key) temporaryKeys.set(root, key = randomBytes(32))
  return key
}

export class QqntAssets {
  private key?: Uint8Array
  private loading?: Promise<void>
  private readonly ctx: Context
  private readonly mediaKey: string | undefined
  private readonly bot: CrossgramQqntBot
  private readonly bridge: BridgeTransport

  constructor(ctx: Context, mediaKey: string | undefined, bot: CrossgramQqntBot, bridge: BridgeTransport) {
    this.ctx = ctx
    this.mediaKey = mediaKey
    this.bot = bot
    this.bridge = bridge
    bot.defineInternalRoute('/asset/:kind/:id', async ({ params, method, headers }) => {
      if (method !== 'GET') return new Response(null, { status: 405 })
      const { kind, id } = params
      if (kind !== 'files' && kind !== 'stickers') return new Response(null, { status: 404 })
      await this.ready()
      const payload = Buffer.from(id, 'base64url')
      let data: unknown
      try {
        const decipher = createDecipheriv('aes-256-gcm', this.loginKey(), payload.subarray(0, 12), { authTagLength: 16 })
        decipher.setAAD(Buffer.from(kind))
        decipher.setAuthTag(payload.subarray(12, 28))
        data = JSON.parse(Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString())
      } catch {
        return new Response(null, { status: 404 })
      }
      const range = headers.get('range')
      return this.bridge.request(`${kind}/asset`, { method: 'POST', data, headers: range ? { range } : undefined })
    })
  }

  ready() {
    return this.loading ??= Promise.resolve().then(() => assetKey(this.ctx, this.mediaKey)).then(key => { this.key = key })
  }

  private loginKey() {
    if (!this.key || !this.bot.selfId) throw new Error('QQNT media key or login identity is unavailable.')
    return createHmac('sha256', this.key).update('qqnt/asset/v1\0').update(this.bot.selfId).digest()
  }

  url(kind: AssetKind, locator: object) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.loginKey(), iv)
    cipher.setAAD(Buffer.from(kind))
    const ciphertext = cipher.update(JSON.stringify(locator))
    const final = cipher.final()
    return this.bot.getInternalUrl(`/asset/${kind}/${Buffer.concat([iv, cipher.getAuthTag(), ciphertext, final]).toString('base64url')}`)
  }
}

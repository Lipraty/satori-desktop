import { createHash, randomUUID } from 'node:crypto'
import { FsError, type DirRef } from '@cordisjs/fs'
import { Bot, normalize, type Universal as SP } from '@satorijs/core'
import { mediaFileHeaders, SapError } from '@satoriapp/protocol'
import { Service, type Context } from 'cordis'

function streamWithSignal(stream: ReadableStream<Uint8Array>, signal: AbortSignal) {
  return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), { signal })
}

// Core needs a registered bot to route internal URLs. Its SP surface is limited
// to upload: native message results are committed by IM, not by this bot.
class NativeAssets extends Bot<SP.User> {
  static inject = ['satori', 'std:fs']

  private readonly directory: DirRef
  private readonly lifetime = new AbortController()

  constructor(ctx: Context, user: SP.User) {
    const login = createHash('sha256').update(user.id).digest('hex')
    const directory = ctx.std.fs.dir(`im/assets/${login}`)
    super(ctx, user, 'im')
    this.user = user
    this.hidden = true
    this.features = ['login.get', 'upload.create']
    this.directory = directory
    this.defineInternalRoute('/asset/:id', request => this.openAsset(request.params.id, request))
  }

  async connect() {
    this.online()
  }

  dispose() {
    this.lifetime.abort()
    return super.dispose()
  }

  async createUpload(...files: Blob[]): Promise<string[]> {
    if (!files.length) return []
    const fs = this.ctx.std.fs
    const signal = this.lifetime.signal
    const created: URL[] = []
    const urls: string[] = []
    signal.throwIfAborted()
    await fs.mkdir(this.directory.url, { recursive: true })
    try {
      for (const file of files) {
        signal.throwIfAborted()
        const id = randomUUID()
        const content = this.directory.file(id)
        const type = this.directory.file(`${id}.type`)
        await content.write(streamWithSignal(file.stream(), signal), { exclusive: true, mode: 0o600 })
        created.push(content.url)
        signal.throwIfAborted()
        await type.write(file.type || 'application/octet-stream', { exclusive: true, mode: 0o600 })
        created.push(type.url)
        signal.throwIfAborted()
        urls.push(this.getInternalUrl(`/asset/${id}`))
      }
      return urls
    } catch (error) {
      await Promise.all(created.map(url => fs.remove(url, { force: true })))
      throw error
    }
  }

  private async openAsset(id: string, request: Request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
      return new Response(null, { status: 404 })
    const signal = AbortSignal.any([this.lifetime.signal, request.signal])
    signal.throwIfAborted()
    const fs = this.ctx.std.fs
    const content = this.directory.file(id)
    let size: number
    let contentType: string
    try {
      const [stats, type] = await Promise.all([
        fs.stat(content.url),
        this.directory.file(`${id}.type`).text(),
      ])
      if (stats.type !== 'file') return new Response(null, { status: 404 })
      size = stats.size
      contentType = type
    } catch (error) {
      if (error instanceof FsError && (error.code === 'NotFound' || error.code === 'NotADirectory'))
        return new Response(null, { status: 404 })
      throw error
    }
    signal.throwIfAborted()
    const { status, headers, range } = mediaFileHeaders(contentType, size, request.headers.get('range'))
    if (request.method === 'HEAD' || status === 416) return new Response(null, { status, headers })
    const source = range ? content.slice(range.start, range.end + 1) : content
    return new Response(streamWithSignal(source.stream(), signal), { status, headers })
  }
}

// The built-in platform supplies ordinary SP results. IM commits those results
// exactly as it does for an external adapter, without a second dispatch.
export class Native {
  static inject = ['database', 'satori', 'std:fs']

  readonly status = 1
  readonly features = [
    'user.get',
    'user.channel.create',
    'channel.get',
    'message.create',
    'message.list',
    'message.delete',
    'upload.create',
  ]

  private readonly ctx: Context
  private readonly self: SP.User
  private assets!: NativeAssets

  constructor(ctx: Context, self: SP.User) {
    this.ctx = ctx
    this.self = self
  }

  async [Service.init]() {
    const assets = await this.ctx.use(NativeAssets, this.self)
    if (!assets) throw new Error('Native asset bot could not be started.')
    this.assets = assets
  }

  createUpload(...files: Blob[]) {
    return this.assets.createUpload(...files)
  }

  async getUser(id: string) {
    const [user] = await this.ctx.database.get('im_users', { platform: 'im', id },
      ['id', 'name', 'nick', 'avatar', 'isBot', 'discriminator'])
    if (!user) throw new SapError('unknown_login')
    return user
  }

  async createDirectChannel(id: string): Promise<SP.Channel> {
    const user = await this.getUser(id)
    return { id, type: 1, name: user.name }
  }

  async getChannel(id: string): Promise<SP.Channel> {
    const [channel] = await this.ctx.database.get('im_channels', { platform: 'im', selfId: this.self.id, id },
      ['id', 'type', 'name', 'parentId', 'position'])
    if (!channel) throw new SapError('unknown_channel')
    return channel
  }

  async createMessage(channelId: string, content: Parameters<SP.Methods['createMessage']>[1]) {
    const channel = await this.getChannel(channelId)
    return [
      {
        id: randomUUID(),
        channel,
        user: this.self,
        content: normalize(content).join(''),
        createdAt: Date.now(),
      },
    ]
  }

  async deleteMessage(channelId: string, id: string) {
    const [row] = await this.ctx.database.get(
      'im_messages',
      {
        platform: 'im',
        selfId: this.self.id,
        channelId,
        id,
      },
      ['userId'],
    )
    if (!row) throw new SapError('unknown_message')
    if (row.userId !== this.self.id) throw new SapError('forbidden')
  }
}

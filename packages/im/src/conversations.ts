import { isDeepStrictEqual } from 'node:util'
import { SapError, type Channel, type ConversationEntry, type IdentifiedLogin, type LoginIdentity } from '@satoriapp/protocol'
import type { CachedChannel, MessageScope, MessageStore } from './persistence/store.ts'

export function channelKey({ platform, selfId, channelId }: MessageScope) {
  return JSON.stringify([platform, selfId, channelId])
}

export function channelResource(row: CachedChannel): Channel {
  return row.channel ?? { id: row.channelId, type: row.kind === 'direct' ? 1 : 0, name: row.channelName }
}

export class Conversations {
  private readonly store: MessageStore
  private readonly identify: (row: CachedChannel) => IdentifiedLogin
  private readonly publish: (entry: ConversationEntry) => void
  private readonly channels = new Map<string, CachedChannel>()
  private readonly entries = new Map<string, ConversationEntry>()
  private readonly dirty = new Set<string>()
  private pending?: Promise<void>

  constructor(store: MessageStore, cached: CachedChannel[], identify: (row: CachedChannel) => IdentifiedLogin,
    publish: (entry: ConversationEntry) => void) {
    this.store = store
    this.identify = identify
    this.publish = publish
    for (const row of cached) {
      const key = channelKey(row)
      this.channels.set(key, row)
      this.dirty.add(key)
    }
    store.onChange = scope => {
      const key = channelKey(scope)
      if (this.channels.has(key)) this.dirty.add(key)
    }
  }

  find(identity: LoginIdentity, channelId: string) {
    return this.channels.get(channelKey({ ...identity, channelId }))
  }

  known(identity: LoginIdentity, channelId: string) {
    const row = this.find(identity, channelId)
    if (!row) throw new SapError('unknown_channel')
    return row
  }

  async remember(login: IdentifiedLogin, channel: Channel, fallback?: string) {
    const scope = { platform: login.platform, selfId: login.user.id, channelId: channel.id }
    const key = channelKey(scope)
    const previous = this.channels.get(key)
    const resource = { ...previous?.channel, ...channel }
    resource.type ??= previous?.kind === 'direct' ? 1 : 0
    resource.name ||= previous?.channelName ?? fallback ?? channel.id
    const row: CachedChannel = {
      ...scope, channel: resource, channelName: resource.name,
      selfName: login.user.name || login.user.id,
      kind: resource.type === 1 ? 'direct' : 'guild',
    }
    if (previous && isDeepStrictEqual(previous.channel, resource) && previous.selfName === row.selfName) return previous
    await this.store.rememberChannel(row)
    this.channels.set(key, row)
    this.dirty.add(key)
    return row
  }

  async loginChanged({ platform, selfId }: LoginIdentity) {
    for (const [key, row] of this.channels) {
      if (row.platform !== platform || row.selfId !== selfId) continue
      const name = this.identify(row).user.name || selfId
      if (name !== row.selfName) {
        row.selfName = name
        await this.store.rememberChannel(row)
      }
      this.dirty.add(key)
    }
    await this.flush()
  }

  async list() {
    await this.flush()
    return { data: [...this.entries.values()] }
  }

  // Serialize snapshots, including any writes committed while the previous one was read.
  async flush() {
    while (this.pending || this.dirty.size) {
      this.pending ??= this.refresh().finally(() => { this.pending = undefined })
      await this.pending
    }
  }

  private async refresh() {
    const keys = [...this.dirty]
    this.dirty.clear()
    const rows = keys.map(key => this.channels.get(key)!)
    const states = await this.store.conversationStates(rows).catch(error => {
      for (const key of keys) this.dirty.add(key)
      throw error
    })
    for (const [i, row] of rows.entries()) {
      const key = keys[i]
      if (this.dirty.has(key)) continue
      const { pinned, unreadCount, lastMessage } = states[i]
      const entry: ConversationEntry = {
        login: this.identify(row), channel: channelResource(row), conversation: { pinned }, unreadCount,
        ...(lastMessage && { message: lastMessage, user: lastMessage.user }),
      }
      if (isDeepStrictEqual(this.entries.get(key), entry)) continue
      this.entries.set(key, entry)
      this.publish(entry)
    }
  }
}

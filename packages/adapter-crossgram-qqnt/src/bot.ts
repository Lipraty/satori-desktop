import type { Http } from '@cordisjs/http'
import { Bot, type Context, Element, Universal, WsClientConfig } from '@satorijs/core'
import z from 'schemastery'
import { Assets } from './assets.ts'
import { history } from './history.ts'
import { QQNTMessageEncoder } from './message.ts'
import * as QQNT from './types.ts'
import { decodeChannel, decodeGuild, decodeGuildMember, decodeMessage, decodeUser } from './utils.ts'
import { WsClient } from './ws.ts'

const baseUrl = 'http://127.0.0.1:18767/v1'

function checkReactionKey(key: string) {
  if (!/^[^:]+:.+/.test(key)) throw new Error('Expected a QQNT reaction key (type:id).')
}

export class QQNTBot extends Bot<QQNTBot.Config> {
  static inject = ['satori', 'std:http']
  static MessageEncoder = QQNTMessageEncoder
  static Config: z<QQNTBot.Config> = z.intersect([
    z.object({
      baseUrl: z.string().description(`QQNT Bridge 地址。默认为 ${baseUrl}。`),
      endpoint: z.string().hidden(),
      wsEndpoint: z.string().description('事件 WebSocket 地址。默认相对于 Bridge 地址连接 events/ws。'),
      token: z.string().role('secret').description('QQNT Bridge 访问令牌。'),
      mediaKey: z.string().role('secret').pattern(/^[\da-f]{64}$/i).description('没有项目文件系统时用于持久化媒体链接的 32 字节十六进制密钥。'),
    }),
    WsClientConfig,
  ])

  readonly http: Http
  readonly assets: Assets
  readonly internal = new QQNT.Internal(this)
  readonly client = new WsClient(this.ctx, this)
  private readonly reactions = new Map<string, Promise<QQNT.ReactionState>>()

  constructor(ctx: Context, config: QQNTBot.Config) {
    super(ctx, config, 'qqnt')
    const url = new URL(config.baseUrl ?? config.endpoint ?? baseUrl)
    if (url.pathname === '/') url.pathname = '/v1/'
    if (!url.pathname.endsWith('/')) url.pathname += '/'
    const defaults: Http.RequestConfig = {
      baseUrl: url.href,
      redirect: 'error',
      headers: config.token ? { Authorization: `Bearer ${config.token}` } : {},
      async responseType(response) {
        try {
          return await response.json()
        } catch {
          // JSON.parse diagnostics can contain private response text.
          throw new Error(`Invalid QQNT response (${response.status}).`)
        }
      },
    }
    this.http = ctx.std.http.extend(defaults)
    this.assets = new Assets(this)
  }

  get signal() {
    return this.client.signal
  }

  connect() {
    return this.client.connect()
  }

  disconnect() {
    return this.client.disconnect()
  }

  async getUser(userId: string) {
    return decodeUser(this, await this.internal.getUser(userId))
  }

  async getFriendList(next?: string) {
    const { users, nextCursor } = await this.internal.getContacts({ cursor: next })
    return { data: users.filter(user => user.id !== this.selfId).map(user => ({ user: decodeUser(this, user) })), next: nextCursor }
  }

  async createDirectChannel(userId: string) {
    return decodeChannel(await this.internal.resolveConversation({ kind: 'direct', id: userId }))
  }

  async getChannel(channelId: string) {
    return decodeChannel(await this.internal.getConversation(channelId))
  }

  async getChannelList(guildId: string, next?: string) {
    if (guildId) {
      const channel = await this.getChannel(guildId)
      return { data: channel.type === Universal.Channel.Type.TEXT ? [channel] : [] }
    }
    const { conversations, nextCursor } = await this.internal.getDialogs({ cursor: next })
    return { data: conversations.map(decodeChannel), next: nextCursor }
  }

  async getGuild(guildId: string) {
    const conversation = await this.internal.getConversation(guildId)
    if (conversation.kind !== 'group') throw new Error('Not a QQNT group.')
    return decodeGuild(this, conversation)
  }

  async getGuildList(next?: string) {
    const { conversations, nextCursor } = await this.internal.getDialogs({ cursor: next })
    const data = conversations.filter(item => item.kind === 'group').map(item => decodeGuild(this, item))
    return { data, next: nextCursor }
  }

  async getGuildMember(guildId: string, userId: string) {
    for await (const member of this.getGuildMemberIter(guildId)) {
      if (member.user?.id === userId) return member
    }
    throw new Error('QQNT group member not found.')
  }

  async getGuildMemberList(guildId: string, next?: string) {
    const { members, nextCursor } = await this.internal.getMembers(guildId, { cursor: next })
    return { data: members.map(member => decodeGuildMember(this, member)), next: nextCursor }
  }

  async getGuildMemberRoleList(guildId: string, userId: string) {
    const member = await this.getGuildMember(guildId, userId)
    return { data: member.roles! }
  }

  async getGuildRoleList(guildId: string) {
    await this.getGuild(guildId)
    return { data: [{ id: 'owner' }, { id: 'administrator' }, { id: 'member' }] }
  }

  async kickGuildMember(guildId: string, userId: string, permanent = false) {
    await this.internal.moderateMember(guildId, userId, { type: 'kick', rejectAddRequest: permanent })
  }

  async muteGuildMember(guildId: string, userId: string, duration: number, reason?: string) {
    if (reason) throw new Error('QQNT does not support a mute reason.')
    if (!Number.isFinite(duration) || duration < 0) throw new RangeError('Invalid mute duration.')
    await this.internal.moderateMember(guildId, userId, duration
      ? { type: 'mute', untilDate: Math.ceil((Date.now() + duration) / 1000) }
      : { type: 'unmute' })
  }

  async setGuildMemberRole(guildId: string, userId: string, roleId: string) {
    if (roleId !== 'administrator') throw new Error('QQNT only supports changing the administrator role.')
    await this.internal.setMemberRole(guildId, userId, { role: roleId })
  }

  async unsetGuildMemberRole(guildId: string, userId: string, roleId: string) {
    if (roleId !== 'administrator') throw new Error('QQNT only supports changing the administrator role.')
    await this.internal.setMemberRole(guildId, userId, { role: 'member' })
  }

  async handleFriendRequest(messageId: string, approve: boolean, comment?: string) {
    if (comment) throw new Error('QQNT does not support approval comments.')
    await this.internal.resolveRequest(messageId, { action: approve ? 'accept' : 'reject' })
  }

  handleGuildMemberRequest(messageId: string, approve: boolean, comment?: string) {
    return this.handleFriendRequest(messageId, approve, comment)
  }

  decodeServiceAction(action: QQNT.ServiceAction, _messageId: string) {
    const { type } = action
    const attrs = type === 'members-joined'
      ? { type, actorId: action.actor?.id, memberIds: action.members.map(member => member.id), viaInviteLink: action.viaInviteLink }
      : { type }
    return Element('qqnt:service', attrs, type === 'phone-call' ? '[QQ call]' : action.text)
  }

  async getMessage(channelId: string, messageId: string) {
    return decodeMessage(this, await this.internal.getMessage({ conversationId: channelId, messageId }))
  }

  getMessageList(channelId: string, next?: string, direction: Universal.Direction = 'before', limit = 50, order: Universal.Order = 'asc') {
    return history(this, channelId, next, direction, limit, order)
  }

  async deleteMessage(channelId: string, messageId: string) {
    await this.internal.deleteMessages({ conversationId: channelId, messageIds: [messageId], forEveryone: true })
  }

  async getReactionList(channelId: string, messageId: string, emojiId: string, next?: string) {
    checkReactionKey(emojiId)
    const { actors, nextOffset } = await this.internal.getMessageReactionActors({
      conversationId: channelId, messageId, reactionKey: emojiId, offset: next,
    })
    return { data: actors.map(({ actor }) => ({ id: actor.userId })), next: nextOffset }
  }

  // The bridge replaces the entire selection. Serialize only writes to the same message.
  private async updateReaction(channelId: string, messageId: string, emojiId: string, selected: boolean) {
    checkReactionKey(emojiId)
    const key = JSON.stringify([this.selfId, channelId, messageId])
    const params = { conversationId: channelId, messageId }
    const read = () => this.internal.getMessageReactions(params)
    const current = this.reactions.get(key)?.catch(read) ?? read()
    const update = current.then(state => {
      const keys = new Set(state.reactions.filter(item => item.selected).map(item => item.key))
      if (keys.has(emojiId) === selected) return state
      if (selected) keys.add(emojiId)
      else keys.delete(emojiId)
      if (keys.size > state.maxSelected) throw new Error('QQNT reaction limit exceeded.')
      return this.internal.setMessageReactions({ ...params, reactionKeys: [...keys] })
    })
    this.reactions.set(key, update)
    try {
      await update
    } finally {
      if (this.reactions.get(key) === update) this.reactions.delete(key)
    }
  }

  createReaction(channelId: string, messageId: string, emojiId: string) {
    return this.updateReaction(channelId, messageId, emojiId, true)
  }

  async deleteReaction(channelId: string, messageId: string, emojiId: string, userId?: string) {
    if (userId != null && userId !== this.selfId) throw new Error('QQNT can only remove your own reaction.')
    await this.updateReaction(channelId, messageId, emojiId, false)
  }
}

export declare namespace QQNTBot {
  interface Config extends WsClientConfig {
    baseUrl?: string
    /** Used by existing desktop projects. */
    endpoint?: string
    wsEndpoint?: string
    token?: string
    mediaKey?: string
  }
}

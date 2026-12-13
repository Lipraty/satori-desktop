import type {} from '@cordisjs/fs'
import { SapError, type ImEvents, type ImMethods, type LoginMethods, type LoginSelector, type Methods } from '@satoriapp/protocol'
import { defineComponent, Service, type Context } from 'cordis'
import Schema from 'schemastery'
import { Conversations } from './conversations.ts'
import { createMessageAssets, MessageAssetsConfig, type OpenMedia } from './media/assets.ts'
import { MessageStore, type CachedChannel } from './persistence/store.ts'
import { Logins } from './satori.ts'
import { messages } from './timeline/messages.ts'

export { AttachmentStore } from './media/cache.ts'

export type { LoginSelector } from '@satoriapp/protocol'

export interface IM extends ImMethods {
  as(login: LoginSelector): LoginMethods
  openMedia: OpenMedia
}

type Hooks = { [K in keyof ImEvents as `im/${K}`]: (event: ImEvents[K]) => void }
export type Dispatch = (...args: { [K in keyof ImEvents]: [K, ImEvents[K]] }[keyof ImEvents]) => void

declare module 'cordis' {
  interface Context { im: IM }
  interface Events extends Hooks {}
}

export const Config = Schema.object({
  media: MessageAssetsConfig,
})

class NativeIM extends Service implements IM {
  readonly openMedia: OpenMedia
  private readonly logins: Logins
  private readonly conversations: Conversations
  private readonly messages: ReturnType<typeof messages>
  private readonly store: MessageStore

  constructor(ctx: Context, store: MessageStore, cached: CachedChannel[], media: MessageAssetsConfig) {
    super(ctx, 'im')
    // The service receiver applies Cordis isolation. Observers cannot fail a committed action.
    const dispatch: Dispatch = (type: keyof ImEvents, ...args: Parameters<Hooks[keyof Hooks]>) => {
      if (!ctx.fiber.isRunning) return
      const name: keyof Hooks = `im/${type}`
      void ctx.parallel(this, name, ...args).catch(error => ctx.logger.error(error))
    }
    this.store = store
    this.openMedia = createMessageAssets(ctx, media)
    this.logins = new Logins(ctx, dispatch)
    this.conversations = new Conversations(store, cached, row => this.logins.identify(row),
      entry => dispatch('conversation-updated', entry))
    this.messages = messages(ctx, this.logins, this.conversations, store, dispatch)
    this.logins.start(this.conversations, this.messages.receive)
  }

  async getLoginList() {
    return this.logins.list()
  }

  getConversationList() {
    return this.conversations.list()
  }

  as(selector: LoginSelector): LoginMethods {
    const { conversations, logins, messages, store } = this
    const identity = logins.resolve(selector)
    const platform = <A extends unknown[], R>(select: (source: Methods) => (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        const bot = logins.require(identity)
        const method = select(bot)
        if (!method) throw new SapError('unsupported')
        return method.apply(bot, args)
      }
    const channel = (id: string) => conversations.known(identity, id)
    const timeline = (channelId: string) => ({ ...identity, channelId })
    return {
      getUser: platform(source => source.getUser),
      getFriendList: platform(source => source.getFriendList),
      getGuild: platform(source => source.getGuild),
      getGuildList: platform(source => source.getGuildList),
      getGuildMember: platform(source => source.getGuildMember),
      getGuildMemberList: platform(source => source.getGuildMemberList),
      getChannel: platform(source => source.getChannel),
      getChannelList: platform(source => source.getChannelList),
      createUpload: platform(source => source.createUpload),
      async createDirectChannel(userId, guildId) {
        const bot = logins.require(identity)
        if (!bot.createDirectChannel) throw new SapError('unsupported')
        const login = logins.login(bot)
        const result = await bot.createDirectChannel(userId, guildId)
        await conversations.remember(login, result)
        await conversations.flush()
        return result
      },
      async pinConversation(id, pinned) {
        if (typeof pinned !== 'boolean') throw new SapError('invalid_request')
        await store.setPinned(channel(id), pinned)
        await conversations.flush()
      },
      createMessage: (id, content) => messages.create(timeline(id), content),
      getMessageList: (id, next, direction, limit, order) => messages.list(timeline(id), { next, direction, limit, order }),
      readMessage: (id, seq) => messages.read(timeline(id), seq),
      deleteMessage: (id, messageId) => messages.remove(timeline(id), messageId, false),
      hideMessage: (id, messageId) => messages.remove(timeline(id), messageId, true),
    }
  }
}

export default defineComponent({
  name: 'sad:im',
  inject: ['satori', 'database', 'std:fs'],
  Config,
  async apply(ctx, { media }) {
    const store = new MessageStore(ctx.database)
    const im = new NativeIM(ctx, store, await store.initialize(), media)
    await im.getConversationList()
  },
})

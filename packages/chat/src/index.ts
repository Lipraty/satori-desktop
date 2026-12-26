import type {} from '@satoriapp/im'
import { stream } from '@satoriapp/rpc'
import type {} from '@satoriapp/ui/server'
import { audio, file, image, quote, text, video, type Element } from '@satorijs/element'
import { defineComponent } from 'cordis'
import type { MessageEvent } from '../shared/protocol.ts'

const loginEvents = ['login-added', 'login-updated', 'login-removed']
const conversationEvents = [...loginEvents, 'message-created', 'message-updated', 'message-deleted', 'message-read',
  'conversation-updated', 'channel-updated', 'channel-deleted', 'guild-updated', 'guild-removed', 'guild-member-updated']

export default defineComponent({
  name: 'chat',
  inject: ['im', 'rpc'],
  apply(ctx) {
    const { im, rpc } = ctx
    ctx.on('chat/windows/rebuild', () => {
      rpc.emit('config.rebuildWindows', null)
      return true
    })
    const conversationChanged = Symbol('chat/conversations')
    ctx.on('im/event', ({ type }) => {
      if (conversationEvents.includes(type)) ctx.emit(conversationChanged)
    })

    rpc.handle('im.getLoginList', async function* () {
      for await (const _ of stream<void>(this.signal, publish => {
        publish()
        return ctx.on('im/event', ({ type }) => {
          if (loginEvents.includes(type)) publish()
        })
      })) yield await im.getLoginList()
      return undefined
    }, 'local')
    rpc.handle('im.getConversationList', async function* () {
      for await (const _ of stream<void>(this.signal, publish => {
        publish()
        return ctx.on(conversationChanged, publish)
      })) yield await im.getConversationList()
      return undefined
    }, 'local')

    // Events belong to the authorized channel, not the host-wide SSE broadcast.
    rpc.handle('im.watchMessages', async function* (platform, selfId, channelId) {
      const pending: MessageEvent[] = []
      for await (const _ of stream<void>(this.signal, publish => {
        // The first batch acknowledges subscription before the window is read.
        publish()
        return ctx.on('im/event', event => {
          const { type, message, channel } = event
          if (event.platform !== platform || event.selfId !== selfId || !message || (channel ?? message.channel)?.id !== channelId) return
          if (type === 'message-created') {
            if (message.seq === undefined || message.syncFlag === undefined) return
            pending.push({ type, message: { ...message, seq: message.seq, syncFlag: message.syncFlag } })
          } else if (type === 'message-updated' || type === 'message-deleted') {
            pending.push({ type, message })
          } else return
          publish()
        })
      })) yield pending.splice(0)
      return undefined
    }, 'local')

    rpc.handle('im.getFriendList', (platform, selfId, ...args) => im.login(platform, selfId).getFriendList(...args), 'local')
    rpc.handle('im.getGuildList', (platform, selfId, ...args) => im.login(platform, selfId).getGuildList(...args), 'local')
    rpc.handle('im.getChannelList', (platform, selfId, ...args) => im.login(platform, selfId).getChannelList(...args), 'local')
    rpc.handle('im.getGuildMemberList', (platform, selfId, ...args) => im.login(platform, selfId).getGuildMemberList(...args), 'local')
    rpc.handle('im.readMessage', (platform, selfId, ...args) => im.login(platform, selfId).readMessage(...args), 'local')
    rpc.handle('im.updateConversation', (platform, selfId, ...args) => im.login(platform, selfId).updateConversation(...args), 'local')
    // Opening history and deleting without a platform echo can change the list silently.
    rpc.handle('im.getMessageList', async (platform, selfId, ...args) => {
      const page = await im.login(platform, selfId).getMessageList(...args)
      ctx.emit(conversationChanged)
      return page
    }, 'local')
    rpc.handle('im.deleteMessage', async (platform, selfId, ...args) => {
      await im.login(platform, selfId).deleteMessage(...args)
      ctx.emit(conversationChanged)
    }, 'local')
    rpc.handle('im.createDirectChannel', (platform, selfId, ...args) => im.login(platform, selfId).createDirectChannel(...args), 'local')
    rpc.handle('im.createMessage', async (platform, selfId, channelId, content, reply, files) => {
      const login = im.login(platform, selfId)
      const elements: Element[] = []
      if (reply !== undefined) elements.push(quote(reply))
      if (content) elements.push(text(content))
      if (files?.length) {
        const urls = await login.createUpload(...files.map(({ name, data, type }) => new File([data], name, { type })))
        for (const [i, { name, type }] of files.entries()) {
          const media = type.startsWith('image/') ? image : type.startsWith('audio/') ? audio : type.startsWith('video/') ? video : file
          elements.push(media(urls[i], { title: name }))
        }
      }
      await login.createMessage(channelId, elements)
    }, 'local')

    ctx.inject(['ui'], ({ ui }) => {
      for (const entry of ['index', 'person']) ui.entry({
        name: entry === 'index' ? 'chat' : entry,
        dev: new URL(`../ui/${entry}.ts`, import.meta.url),
        prod: new URL(`../dist/${entry}.js`, import.meta.url),
      })
    })
  },
})

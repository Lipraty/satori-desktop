import { at, audio, Element, file, image, omit, quote, type Session, text, Universal, video } from '@satorijs/core'
import type { QQNTBot } from './bot.ts'
import type * as QQNT from './types.ts'

function avatar(bot: QQNTBot, source: Partial<QQNT.User>) {
  const locator = source.avatar?.locator
  if (locator && (locator.filePath || locator.avatarUrl || locator.avatarUin || locator.originImageUrl)) {
    return bot.assets.url('files', locator)
  }
  if (source.avatarUrl) return bot.assets.url('files', { kind: 'image', avatarUrl: source.avatarUrl })
  if (source.numericId) return bot.assets.url('files', { kind: 'image', avatarUin: source.numericId })
}

export function decodeUser(bot: QQNTBot, user: Partial<QQNT.User> & { id: string }): Universal.User {
  const self = user.id === bot.selfId ? bot.user : undefined
  const name = user.name !== user.id && user.name !== user.numericId && user.name
  return { id: user.id, name: name || self?.name || user.numericId, avatar: avatar(bot, user) ?? self?.avatar, isBot: user.bot }
}

export function decodeGuildMember(bot: QQNTBot, { user, role }: QQNT.Member): Universal.GuildMember {
  return { user: decodeUser(bot, user), nick: user.alias, roles: [{ id: role }] }
}

type Conversation = Pick<QQNT.Conversation, 'id' | 'kind' | 'avatar' | 'avatarUrl'> & { title?: string }

export function decodeChannel({ id, kind, title }: Conversation): Universal.Channel {
  const type = kind === 'direct' ? Universal.Channel.Type.DIRECT : Universal.Channel.Type.TEXT
  return { id, type, name: title }
}

export function decodeGuild(bot: QQNTBot, group: Conversation): Universal.Guild {
  return { id: group.id, name: group.title, avatar: avatar(bot, group) }
}

function decodeMedia(bot: QQNTBot, media: QQNT.Media) {
  const src = bot.assets.url('files', media.locator)
  const attrs = { title: media.name, width: media.width, height: media.height, size: media.size }
  if (media.kind === 'image') return image(src, attrs)
  if (media.voice || media.locator.kind === 'voice') return audio(src, { ...attrs, duration: media.duration, transcript: media.transcript })
  if (media.locator.videoCodecFormat !== undefined || media.mimeType?.startsWith('video/')) {
    const poster = media.preview && bot.assets.url('files', media.preview.locator)
    return video(src, { ...attrs, duration: media.duration, poster })
  }
  return file(src, attrs)
}

function decodeSticker(bot: QQNTBot, { reference, title, width, height }: QQNT.Sticker) {
  const img = image(bot.assets.url('stickers', reference), { title, width, height })
  switch (reference.kind) {
    case 'market':
      return Element('qqnt:marketface', { id: reference.stickerId, packageId: reference.packageId }, img)
    case 'sysface': {
      const { faceId, faceType, packId, stickerId, resultId } = reference
      return Element('qqnt:sysface', { id: faceId, faceType, packId, stickerId, resultId }, img)
    }
    case 'favorite':
      return Element('qqnt:favorite', { id: reference.resId }, img)
  }
}

function decodeCard({ kind, title, description, url, thumbnailUrl, source, location, groupInvite }: QQNT.Card) {
  const type = groupInvite ? 'group-invite' : kind
  return Element(`qqnt:${type}`, { title, source, ...location, ...groupInvite },
    thumbnailUrl && image(thumbnailUrl, { title }),
    url ? Element('a', { href: url }, title) : title,
    description && Element('br'), description,
  )
}

function decodeButton(botAppid: string, { type, label, ...button }: QQNT.InlineKeyboardButton) {
  const action = type === 0 ? { type: 'link', href: button.data }
    : type === 2 ? { type: 'input', text: button.data } : { type: 'qqnt' }
  return Element('button', { ...button, botAppid, actionType: type, ...action }, label)
}

function decodeText(part: QQNT.TextPart, elements: Element[]) {
  let offset = 0
  for (const entity of part.entities ?? []) {
    if (entity.offset > offset) elements.push(text(part.text.slice(offset, entity.offset)))
    offset = entity.offset + entity.length
    const name = part.text.slice(entity.offset, offset)
    switch (entity.type) {
      case 'mention': elements.push(at(entity.userId, { name: name.replace(/^@/, '') })); break
      case 'mention-all': elements.push(Element('at', { type: 'all' })); break
      case 'qq-face': elements.push(Element('qqnt:face', { id: entity.faceId, faceType: entity.faceType, name }, name)); break
    }
  }
  if (offset < part.text.length) elements.push(text(part.text.slice(offset)))
}

export function decodeMessage(bot: QQNTBot, data: QQNT.Message, conversation?: Conversation): Universal.Message {
  const { id, conversationId, sender, senderId, replyToId, serviceAction } = data
  // History and receipts only carry the conversation ID: group number or user UID.
  conversation ??= { id: conversationId, kind: /^\d+$/.test(conversationId) ? 'group' : 'direct' }
  const channel = decodeChannel(conversation)
  const guild = conversation.kind === 'group' ? decodeGuild(bot, conversation) : undefined
  const user = decodeUser(bot, data.outgoing ? { ...sender, id: bot.selfId } : sender ?? { id: senderId })
  if (!guild && channel.id === user.id && !data.outgoing) {
    if (!channel.name || channel.name === user.id || channel.name === sender?.numericId) channel.name = user.name
    user.avatar ??= avatar(bot, conversation)
  }
  const elements: Element[] = []
  for (const part of data.parts) {
    switch (part.type) {
      case 'text': decodeText(part, elements); break
      case 'markdown': elements.push(Element('qqnt:markdown', part.content)); break
      case 'media': elements.push(decodeMedia(bot, part.media)); break
      case 'sticker': elements.push(decodeSticker(bot, part.sticker)); break
      case 'card': elements.push(decodeCard(part.card)); break
      case 'multi-forward': {
        const { title, preview, locator: { conversationId, rootMessageId, parentMessageId } } = part
        const summary = Element('qqnt:forward', { title, preview }, preview ? `${title}\n${preview}` : title)
        elements.push(Element('message', { forward: true, channelId: conversationId, id: rootMessageId, parentMessageId }, summary))
        break
      }
      case 'inline-keyboard': {
        const { botAppid, rows } = part.keyboard
        for (const { buttons } of rows) {
          elements.push(Element('button-group', buttons.map(button => decodeButton(botAppid, button))))
        }
        break
      }
    }
  }
  if (serviceAction) elements.push(bot.decodeServiceAction(serviceAction, id))
  if (replyToId) elements.unshift(quote(replyToId))
  const member = guild && sender?.alias ? { user, nick: sender.alias } : undefined
  return { id, channel, guild, user, member, elements, content: elements.join(''), createdAt: data.timestamp * 1000 }
}

// SP forwards both internal events and Session._data. Native file locations,
// sticker keys and the conversation's unrelated messages stay on the bridge.
function messageData(message: QQNT.Message): QQNT.Payload<QQNT.Message> {
  const sender = message.sender && omit(message.sender, ['avatar'])
  const parts = message.parts.map(part => {
    switch (part.type) {
      case 'media': return { type: part.type, media: omit(part.media, ['locator', 'preview']) }
      case 'sticker': return { type: part.type, sticker: omit(part.sticker, ['reference']) }
      case 'card': return { type: part.type, card: omit(part.card, ['raw']) }
      default: return part
    }
  })
  return { ...message, sender, parts }
}

function eventData(event: QQNT.Event): QQNT.Payload {
  if (event.type === 'request') return event
  const conversation = omit(event.conversation, ['avatar', 'avatarUrl', 'lastMessage', 'readInboxMaxMessage'])
  if ('message' in event) return { ...event, conversation, message: messageData(event.message) }
  return { ...event, conversation }
}

export function messageSession(bot: QQNTBot, type: 'message-created' | 'message-updated' | 'send', data: Universal.Message, raw?: QQNT.Message) {
  const { channel, guild, user, member, ...message } = data
  const timestamp = type === 'message-created' ? message.createdAt : undefined
  const session = bot.session({ type, timestamp, channel, guild, user, member, message })
  // Core extracts the leading quote and restores it when serializing the Session.
  if (message.elements?.[0]?.type === 'quote') session.content = message.content
  if (raw) session.setInternal('qqnt', { type, message: messageData(raw) })
  return session
}

export function adaptSession(bot: QQNTBot, event: QQNT.Event) {
  const payload = eventData(event)
  bot.dispatch(bot.session({ type: 'internal', _type: `qqnt/${event.type}`, _data: payload }))

  function dispatch(session: Session) {
    session.setInternal('qqnt', payload)
    bot.dispatch(session)
  }

  switch (event.type) {
    case 'request': {
      const { kind, status, id, requester, group, message } = event.request
      const { pendingRequests } = bot.client
      if (status !== 'pending') {
        pendingRequests.delete(id)
        return
      }
      // QQNT enriches a pending request after fetching the applicant's profile.
      if (pendingRequests.has(id) || (kind === 'group-join' && !group)) return
      pendingRequests.add(id)
      const user = decodeUser(bot, { id: requester.id, name: requester.name, numericId: requester.uin })
      dispatch(bot.session({
        type: kind === 'friend' ? 'friend-request' : 'guild-member-request',
        user,
        guild: group,
        member: group && { user },
        message: { id, elements: message ? [text(message)] : [] },
      }))
      break
    }
    case 'message':
    case 'message-edit': {
      const message = decodeMessage(bot, event.message, event.conversation)
      const { guild, createdAt } = message
      const action = event.message.serviceAction
      if (event.type === 'message' && guild && action?.type === 'members-joined') {
        for (const user of action.members) {
          dispatch(bot.session({ type: 'guild-member-added', timestamp: createdAt, guild, user, member: { user }, operator: action.actor }))
        }
      }
      dispatch(messageSession(bot, event.type === 'message' ? 'message-created' : 'message-updated', message))
      break
    }
    case 'message-delete': {
      const channel = decodeChannel(event.conversation)
      const guild = event.conversation.kind === 'group' ? decodeGuild(bot, event.conversation) : undefined
      for (const id of event.messageIds) {
        dispatch(bot.session({ type: 'message-deleted', timestamp: event.timestamp * 1000, channel, guild, message: { id } }))
      }
    }
  }
}

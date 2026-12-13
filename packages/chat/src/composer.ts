import type {} from '@satoriapp/im'
import { file, image, quote, text } from '@satorijs/element'
import type { Context } from 'cordis'
import type { ChannelSummary } from '../shared/protocol.ts'
import { projectMessage } from './common.ts'

export function registerComposer(ctx: Context, known: (id: string) => Promise<ChannelSummary>) {
  ctx.rpc.handle('message.create', async function* ({ conversation_id, content, reply_to, attachments = [] }) {
    const channel = await known(conversation_id)
    if (typeof content !== 'string') throw new TypeError('Expected message text.')
    if (reply_to !== undefined && (typeof reply_to !== 'string' || !reply_to)) throw new TypeError('Expected a reply message ID.')
    if (!Array.isArray(attachments) || attachments.some(attachment => !attachment || typeof attachment.name !== 'string'
      || !attachment.name || typeof attachment.mime_type !== 'string' || !(attachment.data instanceof ArrayBuffer))) {
      throw new TypeError('Expected attachment names, MIME types and binary data.')
    }
    if (!content.trim() && !attachments.length) throw new TypeError('Expected non-empty message text or an attachment.')
    const im = ctx.im
    const elements = reply_to ? [quote(reply_to)] : []
    if (content) elements.push(text(content))
    yield {
      pending_id: crypto.randomUUID(), channel_id: channel.channel_id, created_at: Date.now(),
      user: { id: channel.self_id, name: channel.self_name }, content: elements.join(''),
      ...(attachments.length && { attachments: attachments.map(({ name }) => name) }),
    }
    const bound = im.as({ platform: channel.platform, selfId: channel.self_id })
    if (attachments.length) {
      const files = attachments.map(({ name, mime_type, data }) => new File([data], name, { type: mime_type }))
      const urls = await bound.createUpload(...files)
      if (urls.length !== files.length || urls.some(url => !url)) throw new Error('The IM provider did not return the uploaded attachments.')
      for (const [index, { name, mime_type }] of attachments.entries()) {
        const resource = mime_type.toLowerCase().startsWith('image/') ? image : file
        elements.push(resource(urls[index], { title: name }))
      }
    }
    const sent = await bound.createMessage(channel.channel_id, elements)
    if (!sent.length) throw new Error('The send could not be confirmed. Messages may already have been sent; check the conversation before retrying.')
    // Keep the original one-shot result while also supplying any other confirmations.
    for (let index = 1; index < sent.length; index++) yield projectMessage(sent[index])
    return projectMessage(sent[0])
  })
}

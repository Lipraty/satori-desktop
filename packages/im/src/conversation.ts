import type { Channel, List, LoginIdentity } from '@satoriapp/protocol'
import type { Login } from './account.ts'
import { invoke } from './satori.ts'

export interface ChannelKey extends LoginIdentity {
  channelId: string
}

export async function createDirectChannel(login: Login, id: string, guild?: string) {
  const channel = await invoke(login, 'createDirectChannel', id, guild)
  const key = login.key(channel.id)
  await login.im.saveChannels(login, [channel], [key], id)
  return (await login.im.publish(key)).channel
}

export async function refreshConversations(login: Login, discover = false) {
  const { im } = login
  for (const key of await im.conversationKeys(login)) await im.publish(key)

  const { source, revision } = login
  if (!discover || (!source?.getConversationList && !source?.getChannelList)) return
  const seen = new Set<string>()
  let next: string | undefined
  do {
    let page: List<Channel>
    try {
      page = source.getConversationList
        ? await source.getConversationList(next)
        : await source.getChannelList!('', next)
    } catch {
      return
    }
    if (login.revision !== revision) return
    // A channel listing only implies membership in the conversation list for DMs.
    const entries = source.getConversationList ? page.data : page.data.filter((channel) => channel.type === 1)
    const keys = entries.map((channel) => login.key(channel.id))
    await im.saveChannels(login, page.data, keys)
    for (const key of keys) await im.publish(key)
    next = page.next
    if (!next || seen.has(next)) return
    seen.add(next)
  } while (login.revision === revision)
}

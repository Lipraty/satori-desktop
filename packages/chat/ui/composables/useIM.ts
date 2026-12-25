import type { Universal } from '@satoriapp/protocol'
import { useContext } from '@satoriapp/ui'
import type { Attachment, Methods } from '../../shared/protocol.ts'

export function useIM() {
  const { rpc } = useContext()
  return {
    getLoginList: () => rpc.call('im.getLoginList'),
    getConversationList: () => rpc.call('im.getConversationList'),
    login({ platform, user }: Universal.Login) {
      const address = [platform!, user!.id] as const
      return {
        getFriendList: (...args) => rpc.call('im.getFriendList', ...address, ...args),
        getGuildList: (...args) => rpc.call('im.getGuildList', ...address, ...args),
        getChannelList: (...args) => rpc.call('im.getChannelList', ...address, ...args),
        getGuildMemberList: (...args) => rpc.call('im.getGuildMemberList', ...address, ...args),
        getMessageList: (...args) => rpc.call('im.getMessageList', ...address, ...args),
        readMessage: (...args) => rpc.call('im.readMessage', ...address, ...args),
        deleteMessage: (...args) => rpc.call('im.deleteMessage', ...address, ...args),
        updateConversation: (...args) => rpc.call('im.updateConversation', ...address, ...args),
        createDirectChannel: (...args) => rpc.call('im.createDirectChannel', ...address, ...args),
        createMessage: (channel: string, text: string, reply?: string, files?: Attachment[]) =>
          rpc.call('im.createMessage', ...address, channel, text, reply, files),
        watchMessages: (channel: string) => rpc.call('im.watchMessages', ...address, channel),
      } satisfies Methods & Record<string, unknown>
    },
  }
}

export type IM = ReturnType<typeof useIM>

import { type QQNT, QQNTBot } from '@satoriapp/adapter-crossgram-qqnt'
import { Element } from '@satorijs/core'

export * from '@satoriapp/adapter-crossgram-qqnt'

export class QQNTPlatform extends QQNTBot {
  override decodeServiceAction(action: QQNT.ServiceAction, id: string) {
    return Element('system', { id, kind: action.type }, super.decodeServiceAction(action, id))
  }
}

export default QQNTPlatform

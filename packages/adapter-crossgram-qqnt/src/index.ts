import { QQNTBot } from './bot.ts'
import * as QQNT from './types.ts'

export { QQNT }

export * from './bot.ts'
export * from './message.ts'
export * from './utils.ts'
export * from './ws.ts'

export default QQNTBot

type QQNTEvents = {
  [E in QQNT.Payload as `qqnt/${E['type']}`]: (input: E, bot: QQNTBot) => void
}

declare module '@satorijs/core' {
  interface Session {
    qqnt?: QQNT.Internal & (QQNT.Payload | { type: 'send'; message: QQNT.Payload<QQNT.Message> })
  }
}

declare module 'cordis' {
  interface Events extends QQNTEvents {}
}

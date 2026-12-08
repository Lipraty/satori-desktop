import { defineComponent, type Context } from 'cordis'

import { NATIVE_PICK_FILE_ROUTE, type DesktopBridge } from './contract.js'

export interface NativeService {
  pickFile(): Promise<string | null>
}

declare module 'cordis' {
  interface Context {
    native: NativeService
  }
}

const ElectronRenderer = defineComponent({
  name: 'ElectronRenderer',
  apply(ctx: Context, bridge: DesktopBridge) {
    if (typeof bridge?.call !== 'function')
      throw new TypeError('ElectronRenderer requires a DesktopBridge.')

    ctx.provide('native', {
      async pickFile() {
        const path = await bridge.call(NATIVE_PICK_FILE_ROUTE)
        if (path !== null && typeof path !== 'string')
          throw new TypeError('Invalid file picker response.')
        return path
      },
    })
  },
})

export default ElectronRenderer

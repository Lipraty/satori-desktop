import { Spec } from '@cordisjs/spec'
import QQNTPlatform from './index.ts'
import type {} from '@satoriapp/config'
import type {} from '@satoriapp/ui/server'
import { defineComponent, symbols } from 'cordis'
import type {} from '../shared/protocol.ts'
import { getLoginQr, refreshLoginQr } from './login.ts'

export default defineComponent({
  name: 'sad:qqnt-ui',
  inject: ['satori'],
  apply(ctx) {
    function login(sn: string) {
      const bot = ctx.bots.find((item): item is QQNTPlatform => item instanceof QQNTPlatform && String(item.sn) === sn)
      if (!bot) throw new Error('Unknown QQNT login.')
      return bot
    }

    function account(id: string, sn: number) {
      const bot = login(String(sn))
      // Spec belongs to the Bot's own fiber, not the calling RPC context.
      let source = bot, original: QQNTPlatform | undefined
      while ((original = Reflect.get(source, symbols.original))) source = original
      if (!id || source.ctx[Spec.key]?.config.id !== id) throw new Error('Unknown QQNT login.')
      return bot
    }

    ctx.provide('networkLoginQr', {
      read: (id: string, sn: number) => getLoginQr(account(id, sn)),
      refresh: (id: string, sn: number) => refreshLoginQr(account(id, sn)),
    })

    ctx.inject(['ui'], ({ ui }) => {
      ui.entry({
        name: 'qqnt',
        dev: new URL('../ui/index.ts', import.meta.url),
        prod: new URL('../dist/index.js', import.meta.url),
      })
    })

    ctx.inject(['rpc', 'network'], scope => {
      scope.rpc.handle('qqnt.login.qr', ({ id }) => getLoginQr(login(id)), 'local')
      scope.rpc.handle('qqnt.login.refresh', ({ id }) => refreshLoginQr(login(id)), 'local')
      scope.inject(['ui'], ({ ui }) => {
        ui.entry({
          name: 'qqnt-login',
          dev: new URL('../ui/login.ts', import.meta.url),
          prod: new URL('../dist/login.js', import.meta.url),
        })
      })
    })
  },
})

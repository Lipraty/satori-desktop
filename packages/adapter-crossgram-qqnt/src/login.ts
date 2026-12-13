import { Spec } from '@cordisjs/spec'
import type {} from '@satoriapp/config'
import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui/server'
import { defineComponent, symbols } from 'cordis'
import type {} from '../shared/protocol.ts'
import CrossgramQqntBot from './index.ts'

export default defineComponent({
  name: 'sad:qqnt-login',
  inject: ['satori'],
  apply(ctx) {
    function findBot(id: string) {
      const bot = ctx.satori.bots.find((bot): bot is CrossgramQqntBot =>
        bot instanceof CrossgramQqntBot && String(bot.sn) === id)
      if (!bot) throw new Error('Unknown QQNT login account.')
      return bot
    }

    function findAdapterBot(id: string, sn: number) {
      const bot = findBot(String(sn))
      let original = bot
      let tracked: CrossgramQqntBot | undefined
      while (tracked = Reflect.get(original, symbols.original)) original = tracked
      const adapterId = original.ctx[Spec.key]?.config.id
      if (adapterId === undefined || adapterId !== id) throw new Error('Unknown QQNT login account.')
      return bot
    }

    ctx.provide('networkLoginQr', {
      async read(id, sn) { return findAdapterBot(id, sn).getLoginQr() },
      async refresh(id, sn) { return findAdapterBot(id, sn).refreshLoginQr() },
    })

    ctx.inject(['rpc', 'network'], scope => {
      scope.rpc.handle('qqnt.login.qr', params => findBot(params?.id).getLoginQr(), 'local')
      scope.rpc.handle('qqnt.login.refresh', params => findBot(params?.id).refreshLoginQr(), 'local')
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

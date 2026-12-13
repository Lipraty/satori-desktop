import type {} from '@satoriapp/im'
import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui/server'
import { isDeepStrictEqual } from 'node:util'
import { defineComponent } from 'cordis'
import type { PersonLogin } from '../shared/protocol.ts'
import { observeLogins, openDirect, projection, projectFriend, projectLogin } from './common.ts'

export default defineComponent({
  name: 'sad:person',
  inject: ['im', 'rpc'],
  apply(ctx) {
    ctx.inject(['ui'], ({ ui }) => {
      ui.entry({ name: 'person', dev: new URL('../ui/person.ts', import.meta.url), prod: new URL('../dist/person.js', import.meta.url) })
    })
    const rpc = ctx.rpc
    let current: PersonLogin[] = []
    const logins = projection(() => current)
    const loginsReady = observeLogins(ctx, next => {
      const projected = next.map(projectLogin)
      if (isDeepStrictEqual(current, projected)) return
      current = projected
      logins.publish()
    })
    rpc.handle('login.list', logins.read(loginsReady))
    rpc.handle('friend.list', async ({ login, body }) => {
      const page = await ctx.im.as(login).getFriendList(body.next)
      return { data: page.data.map(projectFriend), ...(page.next !== undefined && { next: page.next }) }
    })
    rpc.handle('user.channel.create', params => openDirect(ctx, params))
  },
})

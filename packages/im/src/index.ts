import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import type {} from '@cordisjs/fs'
import { defineComponent } from 'cordis'
import type { Context } from 'cordis'
import { parseImStatus, type ImStatus } from '@satoriapp/protocol'

export interface Im {
  status(): ImStatus
}

declare module 'cordis' {
  interface Context {
    im: Im
  }
}

export default defineComponent({
  name: 'sad:im',
  inject: ['std:fs'],
  async apply(ctx: Context) {
    await ctx.std.fs.mkdir(ctx.std.fs.resolve('.'), { recursive: true })
    const database = new DatabaseSync(fileURLToPath(ctx.std.fs.resolve('im.sqlite')))

    ctx.effect(() => () => {
      database.close()
    })

    ctx.provide('im', {
      status(): ImStatus {
        return parseImStatus(database.prepare('SELECT sqlite_version() AS sqliteVersion').get())
      },
    })
  },
})

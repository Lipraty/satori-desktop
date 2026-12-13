import type {} from '@satoriapp/ui/server'
import { defineComponent } from 'cordis'

export default defineComponent({
  name: 'sad:settings',
  inject: ['ui'],
  apply(ctx) {
    ctx.ui.entry({
      name: 'settings',
      dev: new URL('../ui/index.ts', import.meta.url),
      prod: new URL('../dist/index.js', import.meta.url),
    })
  },
})

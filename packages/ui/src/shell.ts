import { defineComponent } from 'cordis'
import type {} from './index.ts'

export default defineComponent({
  name: 'sad:shell',
  inject: ['ui'],
  apply(ctx) {
    ctx.ui.entry({
      name: 'shell',
      dev: new URL('../ui/shell.ts', import.meta.url),
      prod: new URL('../dist/shell.js', import.meta.url),
    })
  },
})

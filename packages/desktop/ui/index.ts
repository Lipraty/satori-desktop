import type {} from '@satoriapp/ui'
import { defineComponent } from 'cordis'
import NativeFilePicker from './NativeFilePicker.vue'

export default defineComponent({
  name: 'sad:file-picker',
  inject: ['native', 'slot'],
  apply(ctx) {
    ctx.slot({ name: 'desktop-actions', id: 'pick-file', component: NativeFilePicker })
  },
})

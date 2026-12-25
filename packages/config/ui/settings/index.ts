import { IconSettings24Filled, IconSettings24Regular } from '@iconify-prerendered/vue-fluent'
import type {} from '@satoriapp/ui'
import { defineComponent } from 'cordis'
import { defineComponent as defineView, h, ref } from 'vue'
import SettingsPage from './SettingsPage.vue'

export default defineComponent({
  name: 'sad:settings-ui',
  inject: ['rpc', 'page'],
  apply(ctx) {
    const tab = ref<'appearance' | 'storage' | 'plugins'>('appearance')
    const page = defineView(() => () => h(SettingsPage, {
      tab: tab.value,
      'onUpdate:tab': value => { tab.value = value },
    }))
    ctx.page({
      path: '/plugins', title: 'Settings', placement: 'bottom', layout: 'custom', component: page,
      icon: IconSettings24Regular, activeIcon: IconSettings24Filled,
    })
  },
})

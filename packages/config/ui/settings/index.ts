import { useNavigation } from '@satoriapp/ui'
import { defineComponent } from 'cordis'
import { defineComponent as defineView, h, ref } from 'vue'
import AppearanceStatus from './AppearanceStatus.vue'
import SettingsPage from './SettingsPage.vue'

const path = '/plugins'

export default defineComponent({
  name: 'sad:settings-ui',
  inject: ['rpc', 'page', 'slot'],
  apply(ctx) {
    const tab = ref<string | number>('plugins')
    const page = defineView(() => () => h(SettingsPage, {
      tab: tab.value,
      'onUpdate:tab': (value: string | number) => { tab.value = value },
    }))
    const shortcut = defineView(() => {
      const navigate = useNavigation()
      return () => h(AppearanceStatus, { onOpen: () => {
        tab.value = 'appearance'
        navigate(path)
      } })
    })
    ctx.page({ path, title: 'Settings', icon: 'Settings', placement: 'bottom', layout: 'custom', component: page })
    ctx.slot({ name: 'system-actions', id: 'appearance', component: shortcut })
  },
})

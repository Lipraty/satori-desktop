import { useLocalStorage, usePreferredDark } from '@vueuse/core'
import { inject, provide, watchEffect, type InjectionKey, type Ref } from 'vue'

export const colorModes = { system: 'System', light: 'Light', dark: 'Dark' } as const
export const brandAccents = {
  maia: { label: 'Maia Purple', color: 'var(--chart-4)' },
  koishi: { label: 'Koishi Purple', color: '#5647A0' },
  satori: { label: 'Satori Pink', color: '#E55989' },
  coffee: { label: 'Coffee Brown', color: '#A65E2E' },
} as const

type Theme = { mode: Ref<keyof typeof colorModes>, brand: Ref<keyof typeof brandAccents>, showPlatformBadges: Ref<boolean> }
const themeKey: InjectionKey<Theme> = Symbol('satori:theme')

export function provideTheme(): Theme {
  const options = { flush: 'sync', writeDefaults: false } as const
  const theme = {
    mode: useLocalStorage<keyof typeof colorModes>('satori.color-mode', 'system', {
      ...options,
      serializer: { read: stored => Object.hasOwn(colorModes, stored) ? stored as keyof typeof colorModes : 'system', write: String },
    }),
    brand: useLocalStorage<keyof typeof brandAccents>('satori.brand-accent', 'maia', {
      ...options,
      serializer: { read: stored => Object.hasOwn(brandAccents, stored) ? stored as keyof typeof brandAccents : 'maia', write: String },
    }),
    showPlatformBadges: useLocalStorage('satori.platform-badges', true, {
      ...options,
      serializer: { read: stored => stored !== 'hide', write: value => value ? 'show' : 'hide' },
    }),
  }
  // Menus and dialogs are portalled to body, outside the app root.
  const root = document.documentElement
  const systemDark = usePreferredDark()
  watchEffect(() => {
    root.classList.toggle('dark', theme.mode.value === 'system' ? systemDark.value : theme.mode.value === 'dark')
    const brand = theme.brand.value
    const color = brand === 'maia' ? '' : brandAccents[brand].color
    root.style.setProperty('--primary', color)
    root.style.setProperty('--sidebar-primary', color)
  })
  provide(themeKey, theme)
  return theme
}

export function useTheme(): Theme {
  const theme = inject(themeKey)
  if (!theme) throw new Error('Appearance settings require the Satori WebUI')
  return theme
}

import { useLocalStorage, useMediaQuery, usePreferredDark } from '@vueuse/core'
import { computed, inject, provide, watchEffect, type InjectionKey, type Ref } from 'vue'

export const colorModes = { system: 'System', light: 'Light', dark: 'Dark' } as const
export const brandAccents = {
  maia: { label: 'Maia Purple', color: 'var(--chart-4)' },
  koishi: { label: 'Koishi Purple', color: '#5647A0' },
  satori: { label: 'Satori Pink', color: '#E55989' },
  coffee: { label: 'Coffee Brown', color: '#A65E2E' },
} as const

const chatSpacing = {
  compact: { gap: '.375rem', padding: '.3125rem' },
  default: { gap: '.625rem', padding: '.5rem' },
  roomy: { gap: '1rem', padding: '.75rem' },
} as const

type Theme = {
  mode: Ref<keyof typeof colorModes>
  dark: Readonly<Ref<boolean>>
  brand: Ref<keyof typeof brandAccents>
  showPlatformBadges: Ref<boolean>
  textSize: Ref<number>
  spacing: Ref<keyof typeof chatSpacing>
  reduceMotion: Ref<boolean>
  systemReducedMotion: Readonly<Ref<boolean>>
  reducedMotion: Readonly<Ref<boolean>>
}
const themeKey: InjectionKey<Theme> = Symbol('satori:theme')

export function provideTheme(): Theme {
  const options = { flush: 'sync', writeDefaults: false } as const
  function choice<K extends string>(key: string, choices: Record<K, unknown>, fallback: K) {
    return useLocalStorage<K>(key, fallback, {
      ...options,
      serializer: { read: stored => Object.hasOwn(choices, stored) ? stored as K : fallback, write: String },
    })
  }

  const systemDark = usePreferredDark()
  const mode = choice('satori.color-mode', colorModes, 'system')
  const systemReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const reduceMotion = useLocalStorage('satori.reduce-motion', false, options)
  const theme: Theme = {
    mode,
    dark: computed(() => mode.value === 'system' ? systemDark.value : mode.value === 'dark'),
    brand: choice('satori.brand-accent', brandAccents, 'maia'),
    showPlatformBadges: useLocalStorage('satori.platform-badges', true, {
      ...options,
      serializer: { read: stored => stored !== 'hide', write: value => value ? 'show' : 'hide' },
    }),
    textSize: useLocalStorage('satori.chat-text-size', 14, {
      ...options,
      serializer: {
        read(stored) {
          const size = Number(stored)
          return Number.isInteger(size) && size >= 12 && size <= 20 ? size : 14
        },
        write: String,
      },
    }),
    spacing: choice('satori.chat-spacing', chatSpacing, 'default'),
    reduceMotion,
    systemReducedMotion,
    reducedMotion: computed(() => reduceMotion.value || systemReducedMotion.value),
  }
  // Menus and dialogs are portalled to body, outside the app root.
  const root = document.documentElement
  watchEffect(() => {
    root.classList.toggle('dark', theme.dark.value)
    root.classList.toggle('reduce-motion', theme.reducedMotion.value)
    const brand = theme.brand.value
    const color = brand === 'maia' ? '' : brandAccents[brand].color
    root.style.setProperty('--primary', color)
    root.style.setProperty('--sidebar-primary', color)
  })
  watchEffect(() => {
    const { gap, padding } = chatSpacing[theme.spacing.value]
    root.style.setProperty('--chat-font-size', `${theme.textSize.value}px`)
    root.style.setProperty('--chat-group-gap', gap)
    root.style.setProperty('--chat-bubble-padding-y', padding)
  })
  provide(themeKey, theme)
  return theme
}

export function useTheme(): Theme {
  const theme = inject(themeKey)
  if (!theme) throw new Error('Appearance settings require the Satori WebUI')
  return theme
}

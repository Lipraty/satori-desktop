import { computed, inject, provide, shallowRef, watch, type InjectionKey, type Ref } from 'vue'

export const colorModes = { system: 'System', light: 'Light', dark: 'Dark' } as const
export const brandAccents = {
  koishi: { label: 'Koishi Purple', color: '#5647A0' },
  satori: { label: 'Satori Pink', color: '#E55989' },
  coffee: { label: 'Coffee Brown', color: '#A65E2E' },
} as const

type Theme = { mode: Ref<keyof typeof colorModes>, brand: Ref<keyof typeof brandAccents>, showPlatformBadges: Ref<boolean> }
const themeKey: InjectionKey<Theme> = Symbol('satori:theme')

function preference<T extends string>(name: string, choices: Record<T, unknown>, fallback: T) {
  const key = `satori.${name}`
  let initial = fallback
  try {
    const stored = localStorage.getItem(key)
    if (stored && Object.hasOwn(choices, stored)) initial = stored as T
  } catch {
    // Storage can be blocked; the appearance controls still work for this window.
  }
  const value = shallowRef<T>(initial)
  watch(value, next => {
    try { localStorage.setItem(key, next) } catch { /* Storage is unavailable. */ }
  }, { flush: 'sync' })
  return value
}

export function provideTheme(): Theme {
  const platformBadges = preference<'show' | 'hide'>('platform-badges', { show: true, hide: false }, 'show')
  const theme = {
    mode: preference('color-mode', colorModes, 'system'),
    brand: preference('brand-accent', brandAccents, 'koishi'),
    showPlatformBadges: computed({
      get: () => platformBadges.value === 'show',
      set: value => { platformBadges.value = value ? 'show' : 'hide' },
    }),
  }
  provide(themeKey, theme)
  return theme
}

export function useTheme(): Theme {
  const theme = inject(themeKey)
  if (!theme) throw new Error('Appearance settings require the Satori application shell')
  return theme
}

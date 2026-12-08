import type { DesktopBridge } from '@satoriapp/electron/contract'

declare global {
  const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined
  const MAIN_WINDOW_VITE_NAME: string

  interface Window {
    sadDesktop: DesktopBridge
  }
}

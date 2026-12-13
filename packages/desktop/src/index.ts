import { accessSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {} from '@satoriapp/electron'
import type {} from '@satoriapp/im'
import type {} from '@satoriapp/rpc-ipc'
import { webRoot } from '@satoriapp/ui/server'
import { defineComponent } from 'cordis'
import type { BrowserWindow, WebContents } from 'electron'
import { DESKTOP_CONNECT_CHANNEL, DESKTOP_NATIVE_CHANNEL, DESKTOP_OPEN_EXTERNAL_CHANNEL, DESKTOP_PORT_CHANNEL } from '../shared/contract.ts'
import { createMediaProtocolHandler } from './media.ts'
import { MEDIA_SCHEME, UI_DOCUMENT, UI_SCHEME } from './schemes.ts'
import { createUiProtocolHandler } from './ui.ts'

const preload = fileURLToPath(new URL('../dist/preload.cjs', import.meta.url))

export default defineComponent({
  name: 'sad:desktop',
  inject: ['electron:app', 'electron:windows', 'electron:ipc', 'electron:dialog', 'electron:protocol', 'electron:shell', 'ui', 'rpcIpc'],
  apply(ctx) {
    accessSync(preload)
    accessSync(join(webRoot, 'index.html'))

    const { app, dialog, ipc, protocol, shell, windows } = ctx.electron
    const { rpcIpc, ui } = ctx
    let media: ReturnType<typeof createMediaProtocolHandler> | undefined
    ctx.inject(['im'], scope => {
      const lifetime = new AbortController()
      const handler = createMediaProtocolHandler((...args) => scope.im.openMedia(...args), app.paths.userData, lifetime.signal)
      media = handler
      scope.effect(() => () => {
        if (media === handler) media = undefined
        lifetime.abort()
      })
    })
    protocol.handle(MEDIA_SCHEME, request => media?.(request) ?? new Response(null, {
      status: 404, headers: { 'Access-Control-Allow-Origin': '*' },
    }))
    protocol.handle(UI_SCHEME, createUiProtocolHandler(protocol, webRoot, pathname => ui.asset(pathname)))
    ui.entry({
      name: 'desktop',
      dev: new URL('../ui/index.ts', import.meta.url),
      prod: new URL('../dist/index.js', import.meta.url),
    })

    let window: BrowserWindow | undefined
    function isDesktopSender(sender: WebContents) {
      return window && !window.isDestroyed() && window.webContents === sender
    }

    ipc.on(DESKTOP_CONNECT_CHANNEL, ({ sender, senderFrame }) => {
      if (senderFrame && isDesktopSender(sender))
        rpcIpc.attach(ipc.connectPort(senderFrame, DESKTOP_PORT_CHANNEL))
    })
    ipc.handle(DESKTOP_NATIVE_CHANNEL, async ({ sender }) => {
      if (!isDesktopSender(sender)) throw new Error('Rejected Electron IPC invocation from an untrusted frame.')
      const result = await dialog.openFile({ properties: ['openFile'] }, sender)
      return result.canceled ? null : (result.filePaths[0] ?? null)
    })
    ipc.handle(DESKTOP_OPEN_EXTERNAL_CHANNEL, ({ sender }, url) => {
      if (!isDesktopSender(sender)) throw new Error('Rejected Electron IPC invocation from an untrusted frame.')
      return shell.openExternal(url)
    })

    function showWindow() {
      if (app.isQuitting) return
      if (!window || window.isDestroyed()) {
        window = windows.open({ url: UI_DOCUMENT, preload, width: 900, height: 620 })
      } else {
        if (window.isMinimized()) window.restore()
        window.focus()
      }
    }

    app.onActivate(showWindow)
    app.onSecondInstance(showWindow)
    // Register a listener to suppress Electron's default quit-on-last-window.
    app.onWindowAllClosed(() => { window = undefined })
    showWindow()
  },
})

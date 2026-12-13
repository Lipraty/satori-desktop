import { accessSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {} from '@satoriapp/electron'
import type {} from '@satoriapp/protocol'
import { RpcError, type RpcPeer } from '@satoriapp/rpc'
import type {} from '@satoriapp/rpc-ipc'
import type { Context } from 'cordis'
import type { BrowserWindow, WebContents, WebFrameMain } from 'electron'
import { DESKTOP_CONNECT_CHANNEL, DESKTOP_PORT_CHANNEL } from '../../shared/ipc.ts'
import { webRoot, type UI } from '../index.ts'
import { createMediaProtocolHandler } from './media.ts'
import { MEDIA_SCHEME, UI_DOCUMENT, UI_SCHEME } from './schemes.ts'
import { createUiProtocolHandler } from './ui.ts'

const preload = fileURLToPath(new URL('../../dist/preload.cjs', import.meta.url))

export function mountElectron(ctx: Context, ui: UI) {
  accessSync(preload)
  accessSync(join(webRoot, 'index.html'))

  const { app, dialog, ipc, protocol, shell, windows } = ctx.electron
  const { rpc, rpcIpc } = ctx
  let media: ((request: Request) => Promise<Response>) | undefined
  ctx.inject(['im'], scope => {
    const lifetime = new AbortController()
    const handler = createMediaProtocolHandler(scope, app.userData, lifetime.signal)
    media = handler
    return () => {
      if (media === handler) media = undefined
      lifetime.abort()
    }
  })
  protocol.handle(MEDIA_SCHEME, request => media?.(request) ?? new Response(null, {
    status: 404, headers: { 'Access-Control-Allow-Origin': '*' },
  }))
  protocol.handle(UI_SCHEME, createUiProtocolHandler(protocol, webRoot, pathname => ui.asset(pathname)))

  let window: BrowserWindow | undefined
  let connection: { peer: RpcPeer, sender: WebContents, frame: WebFrameMain, detach: () => void } | undefined

  function revoke(sender?: WebContents) {
    if (!connection || sender && connection.sender !== sender) return
    const { detach } = connection
    connection = undefined
    detach()
  }

  function trustedSender(peer: RpcPeer): WebContents {
    if (!connection || peer !== connection.peer || !window || window.isDestroyed()
      || window.webContents !== connection.sender || !windows.isOwnedFrame(connection.frame))
      throw new RpcError(403, 'Rejected native RPC invocation from an untrusted frame.')
    return connection.sender
  }

  ipc.handle(DESKTOP_CONNECT_CHANNEL, ({ sender, senderFrame }) => {
    if (!senderFrame || !window || window.isDestroyed() || window.webContents !== sender)
      throw new Error('Rejected Electron IPC connection from an untrusted frame.')

    revoke()
    const peer: RpcPeer = Object.freeze({ local: true, crossOrigin: false, authenticated: false })
    const port = ipc.connectPort(senderFrame, DESKTOP_PORT_CHANNEL)
    const detach = rpcIpc.attach(port, peer)
    connection = { peer, sender, frame: senderFrame, detach }
  })
  rpc.handle('native.pickFile', async (_payload, _signal, peer) => {
    const result = await dialog.openFile(trustedSender(peer))
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  rpc.handle('native.openExternal', (url, _signal, peer) => {
    trustedSender(peer)
    return shell.openExternal(url)
  })

  function showWindow() {
    if (app.isQuitting) return
    if (!window || window.isDestroyed()) {
      const opened = window = windows.open({
        url: UI_DOCUMENT, preload, width: 900, height: 620,
        titleBarStyle: 'hidden',
        ...(process.platform === 'darwin'
          ? { trafficLightPosition: { x: 12, y: 14 } }
          : { titleBarOverlay: { height: 44 } }),
      })
      const contents = opened.webContents
      opened.once('closed', () => revoke(contents))
    } else {
      if (window.isMinimized()) window.restore()
      window.focus()
    }
  }

  app.on('activate', showWindow)
  app.on('second-instance', showWindow)
  // Keep the backend alive when the last window closes.
  app.on('window-all-closed', () => { window = undefined })
  showWindow()
}

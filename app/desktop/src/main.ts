import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import Fs from '@cordisjs/fs'
import NodeFs from '@cordisjs/fs-node'
import ElectronMain from '@satoriapp/electron/main'
import Im from '@satoriapp/im'
import ServerIpc from '@satoriapp/server-ipc'
import { Context, defineComponent } from 'cordis'
import { app } from 'electron'

const userDataOverride = app.commandLine.getSwitchValue('user-data-dir')
if (userDataOverride)
  app.setPath('userData', resolve(userDataOverride))

const Desktop = defineComponent({
  name: 'sad:desktop',
  async apply(ctx) {
    await ctx.use(Fs, { baseUrl: pathToFileURL(app.getPath('userData') + sep).href })
    await ctx.use(NodeFs)
    await ctx.use(Im)
    await ctx.use(ElectronMain, {
      rendererFile: join(import.meta.dirname, '../renderer', MAIN_WINDOW_VITE_NAME, 'index.html'),
      preloadFile: join(import.meta.dirname, 'preload.cjs'),
      devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL,
    })
    await ctx.use(ServerIpc)
    await ctx.inject(['desktop:windows'], (ctx) => {
      ctx.desktop.windows.open()
    })
  },
})

const desktop = new Context().use(Desktop)
let stopping = false
let stopped = false
app.on('before-quit', (event) => {
  if (stopped)
    return
  event.preventDefault()
  if (stopping)
    return
  stopping = true
  void desktop.dispose().then(() => {
    stopped = true
    app.quit()
  }, (error: unknown) => {
    console.error('Failed to stop Satori Desktop:', error)
    app.exit(1)
  })
})

// Electron cannot emit ready until the ESM entry finishes evaluating.
void desktop.then(undefined, async (error: unknown) => {
  console.error('Failed to start Satori Desktop:', error)
  try {
    await desktop.dispose()
  } catch (cleanupError) {
    console.error('Failed to clean up Satori Desktop:', cleanupError)
  } finally {
    app.exit(1)
  }
})

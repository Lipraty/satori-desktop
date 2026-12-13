import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Desktop from '@satoriapp/desktop'
import { DESKTOP_SCHEMES, MEDIA_BASE, MEDIA_SCHEME, UI_DOCUMENT, UI_SCHEME } from '@satoriapp/desktop/schemes'
import ElectronMain from '@satoriapp/electron'
import { initialize } from '@satoriapp/electron/early'
import { AttachmentStore } from '@satoriapp/im'
import Rpc, { observable } from '@satoriapp/rpc'
import RpcIpc from '@satoriapp/rpc-ipc'
import Ui from '@satoriapp/ui/server'
import Shell from '@satoriapp/ui/shell'
import { Context } from 'cordis'
import { BrowserWindow, net, protocol } from 'electron'

const scheme = 'satori-lifecycle'
const preload = fileURLToPath(new URL('../../../desktop/dist/preload.cjs', import.meta.url))
const { app, dialog, home, primary } = initialize([
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ...DESKTOP_SCHEMES,
])
assert.equal(primary, true)

const root = new Context()
const deadline = setTimeout(() => {
  console.error('Electron lifecycle test timed out.')
  app.exit(1)
}, 12_000)

async function fail(error) {
  console.error(error)
  await root.fiber.dispose()
  clearTimeout(deadline)
  app.exit(1)
}

async function prepareRenderer(window) {
  const contents = window.webContents
  if (contents.getURL() !== UI_DOCUMENT || contents.isLoadingMainFrame())
    await once(contents, 'did-finish-load')
  await contents.executeJavaScript(`import('/_sad-runtime/rpc.js').then(({ startCall }) => {
    window.callForTest = (route, payload) => startCall(window.sadDesktop, route, payload)
  })`)
  return contents
}

async function run() {
  await Promise.all([root.use(ElectronMain), root.use(Rpc)])
  assert.equal(root.electron.app.paths.userData, home)
  assert.deepEqual(await readdir(home), [], 'Chromium must not populate Home before the project is staged')

  const temporary = root.inject(['electron:protocol'], (ctx) => {
    ctx.electron.protocol.handle(scheme, () => new Response('registered on a child Fiber'))
    assert.throws(() => ctx.electron.protocol.handle(scheme, () => new Response('duplicate')), /already handled/)
  })
  await temporary
  assert.equal(await (await net.fetch(`${scheme}://test/`)).text(), 'registered on a child Fiber')
  await temporary.dispose()
  assert.equal(protocol.isProtocolHandled(scheme), false)

  const { rpc } = root
  const cancelled = { observer: Promise.withResolvers(), window: Promise.withResolvers() }
  rpc.handle('double', payload => payload * 2)
  rpc.handle('echo', payload => payload)
  rpc.handle('observed', function* () {
    const value = observable({ text: 'A' })
    yield value
    value.text += 'B'
    yield value
    return value
  })
  rpc.handle('watch', async function* (source, signal) {
    try {
      yield 'watching'
      if (!signal.aborted) await once(signal, 'abort')
    } finally {
      cancelled[source].resolve(signal.aborted)
    }
  })
  await Promise.all([root.use(RpcIpc), root.use(Ui), root.use(Shell)])

  const desktop = root.use(Desktop)
  await desktop
  const { windows } = root.electron
  const [window] = windows.list()
  const contents = await prepareRenderer(window)
  const { sandbox, contextIsolation, nodeIntegration } = contents.getLastWebPreferences()
  assert.deepEqual({ sandbox, contextIsolation, nodeIntegration }, { sandbox: true, contextIsolation: true, nodeIntegration: false })
  assert.equal(await contents.executeJavaScript('Object.isFrozen(window.sadDesktop) && typeof require === "undefined"'), true)
  const title = await contents.executeJavaScript(`new Promise(resolve => {
    const observer = new MutationObserver(check)
    function check() {
      const heading = document.querySelector('.satori-shell h1')
      if (!heading) return
      observer.disconnect()
      resolve(heading.textContent)
    }
    observer.observe(document.body, { childList: true, subtree: true })
    check()
  })`)
  assert.equal(title, 'Satori Desktop')
  assert.equal(await contents.executeJavaScript('Promise.resolve(window.callForTest("double", 21))'), 42)
  assert.deepEqual(await contents.executeJavaScript(`(async () => {
    const bytes = Uint8Array.of(0, 127, 128, 255)
    return Array.from(new Uint8Array(await window.callForTest('echo', bytes.buffer)))
  })()`), [0, 127, 128, 255])
  assert.deepEqual(await contents.executeJavaScript(`(async () => {
    const call = window.callForTest('observed')
    const values = []
    const reading = (async () => {
      for await (const value of call) values.push(value.text)
    })()
    const final = await call
    await reading
    return { values, final }
  })()`), { values: ['A', 'AB'], final: { text: 'AB' } })
  await contents.executeJavaScript(`void (window.updateForTest = new Promise(resolve => {
    const unsubscribe = window.sadDesktop.subscribe('lifecycle.update', value => {
      unsubscribe()
      resolve(value)
    })
  }))`)
  rpc.emit('lifecycle.update', { value: 42 })
  assert.deepEqual(await contents.executeJavaScript('window.updateForTest'), { value: 42 })
  assert.equal(await contents.executeJavaScript(`(async () => {
    for await (const value of window.callForTest('watch', 'observer')) return value
  })()`), 'watching')
  assert.equal(await cancelled.observer.promise, true)

  const showOpenDialog = dialog.showOpenDialog
  dialog.showOpenDialog = async (owner) => {
    assert.equal(owner, window)
    return { canceled: false, filePaths: ['/native-picker-result'] }
  }
  try {
    assert.equal(await contents.executeJavaScript('window.sadDesktop.pickFile()'), '/native-picker-result')
  } finally {
    dialog.showOpenDialog = showOpenDialog
  }
  assert.match(await contents.executeJavaScript('window.sadDesktop.openExternal("file:///tmp/unsafe").catch(error => error.message)'), /only open external HTTP and HTTPS URLs/)
  assert.equal(await contents.executeJavaScript('fetch("/entries/missing.js").then(response => response.status)'), 404)

  const media = `${MEDIA_BASE}qq/42/`
  assert.equal(await contents.executeJavaScript(`fetch('${media}cache').then(response => response.status)`), 404)
  const mediaProvider = root.use({
    apply(ctx) {
      const cache = new AttachmentStore({ dir: join(home, 'media'), maxEntryBytes: 8 })
      ctx.effect(() => () => cache.dispose())
      ctx.provide('im', {
        async openMedia({ key, path }, _range, signal) {
          if (path === 'cache') return cache.resolve(key, () => new Response('abcdef'), signal)
          if (path === 'stream') return cache.resolve(key, () => new Response('direct stream fallback', {
            headers: { 'Content-Length': '22' },
          }), signal)
        },
      })
    },
  })
  await mediaProvider
  assert.deepEqual(await contents.executeJavaScript(`(async () => {
    const response = await fetch('${media}cache', { headers: { Range: 'bytes=1-3' } })
    return [response.status, response.headers.get('content-range'), await response.text()]
  })()`), [206, 'bytes 1-3/6', 'bcd'])
  assert.deepEqual(await contents.executeJavaScript(`(async () => {
    const response = await fetch('${media}stream')
    return [response.status, await response.text()]
  })()`), [200, 'direct stream fallback'])
  assert.equal(await contents.executeJavaScript(`fetch('${media}missing').then(response => response.status)`), 404)
  await mediaProvider.dispose()
  assert.equal(await contents.executeJavaScript(`fetch('${media}cache').then(response => response.status)`), 404)

  const navigation = once(contents, 'will-navigate')
  await contents.executeJavaScript(`void (location.href = ${JSON.stringify(UI_DOCUMENT + '?untrusted')})`)
  const [attempt] = await navigation
  assert.equal(attempt.defaultPrevented, true)
  assert.equal(await contents.executeJavaScript('window.open("https://example.invalid/") === null'), true)

  const unowned = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true } })
  try {
    await unowned.loadURL(UI_DOCUMENT)
    assert.throws(() => root.electron.ipc.connectPort(unowned.webContents.mainFrame, 'test:port'), /untrusted frame/)
    assert.match(await unowned.webContents.executeJavaScript('window.sadDesktop.pickFile().catch(error => error.message)'), /untrusted frame/)
  } finally {
    unowned.destroy()
  }

  const sibling = windows.open({ url: UI_DOCUMENT, preload, show: false })
  try {
    const siblingContents = await prepareRenderer(sibling)
    assert.match(await siblingContents.executeJavaScript('window.sadDesktop.openExternal("file:///tmp/unsafe").catch(error => error.message)'), /untrusted frame/)
  } finally {
    sibling.destroy()
  }

  assert.equal(await contents.executeJavaScript(`(async () => {
    window.activeWatch = window.callForTest('watch', 'window')[Symbol.asyncIterator]()
    return (await window.activeWatch.next()).value
  })()`), 'watching')
  const closed = once(window, 'closed')
  window.close()
  await closed
  assert.equal(await cancelled.window.promise, true)
  assert.equal(await rpc.call('double', 4), 8)

  app.emit('second-instance', {}, [], home)
  const [reopened] = windows.list()
  const reopenedContents = await prepareRenderer(reopened)
  assert.equal(await reopenedContents.executeJavaScript('Promise.resolve(window.callForTest("double", 20))'), 40)

  let child
  const utility = root.inject(['electron:process'], async ctx => {
    child = await ctx.electron.process.fork({ entry: fileURLToPath(new URL('backend.mjs', import.meta.url)) })
  })
  await utility
  await utility.dispose()
  assert.equal(await child.exited, 0)

  let starting
  const slowStartup = root.inject(['electron:process'], (ctx) => {
    starting = ctx.electron.process.fork({
      entry: fileURLToPath(new URL('backend.mjs', import.meta.url)),
      args: ['--withhold-ready', '--ignore-shutdown'],
      shutdownTimeoutMs: 100,
    })
  })
  await slowStartup
  const stopped = assert.rejects(starting, /stopped before it was ready/)
  await slowStartup.dispose()
  await stopped

  await root.inject(['electron:app'], (ctx) => {
    let stopping = false
    ctx.electron.app.onBeforeQuit((event) => {
      event.preventDefault()
      if (stopping)
        return
      stopping = true
      void (async () => {
        assert.equal(ctx.electron.app.isQuitting, true)
        await desktop.dispose()
        assert.equal(protocol.isProtocolHandled(UI_SCHEME), false)
        assert.equal(protocol.isProtocolHandled(MEDIA_SCHEME), false)
        assert.equal(reopened.isDestroyed(), true)
        assert.equal(await rpc.call('double', 3), 6)
        await root.fiber.dispose()
        console.log('Electron lifecycle: sandboxed app-local UI, RPC, direct media and graceful shutdown passed.')
        clearTimeout(deadline)
        app.quit()
      })().catch(fail)
    })
  })
  root.electron.app.quit()
}

void run().catch(fail)

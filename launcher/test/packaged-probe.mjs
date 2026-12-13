import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { once } from 'node:events'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app as nativeApp } from 'electron'
import { defineComponent } from 'cordis'
import { MEDIA_BASE, UI_DOCUMENT } from '@satoriapp/desktop/schemes'

export default defineComponent({
  name: 'sad:packaged-smoke-test',
  inject: ['electron:app', 'electron:windows', 'ui', 'rpcIpc'],
  apply(ctx) {
    const { app, windows } = ctx.electron
    const report = (state, data) => appendFileSync(join(dirname(app.paths.userData), 'report.jsonl'),
      JSON.stringify({ state, pid: process.pid, ...data }) + '\n')
    const fail = (error) => {
      clearTimeout(deadline)
      report('failed', { error: String(error.stack ?? error) })
      app.exit(1)
    }
    const deadline = setTimeout(() => fail(new Error('Timed out waiting for the packaged WebUI')), 15_000)
    nativeApp.once('quit', (_event, code) => report('quit', { code }))
    void prove().then(() => {
      clearTimeout(deadline)
      report('ready')
      app.quit()
    }, fail)

    async function prove() {
      let window
      while (!(window = windows.list()[0])) await delay(25)
      const contents = window.webContents
      if (contents.getURL() !== UI_DOCUMENT || contents.isLoadingMainFrame()) await once(contents, 'did-finish-load')
      const { sandbox, contextIsolation, nodeIntegration } = contents.getLastWebPreferences()
      assert.deepEqual({ sandbox, contextIsolation, nodeIntegration }, { sandbox: true, contextIsolation: true, nodeIntegration: false })
      assert.equal(contents.getURL(), UI_DOCUMENT)
      assert.equal(await contents.executeJavaScript(`new Promise(resolve => {
        const check = () => {
          const element = document.querySelector('nav[aria-label="Pages"] [aria-label="Settings"]')
          if (element) { observer.disconnect(); resolve(element.getAttribute('aria-label')) }
        }
        const observer = new MutationObserver(check)
        observer.observe(document.body, { childList: true, subtree: true })
        check()
      })`), 'Settings')
      assert.equal(await contents.executeJavaScript('typeof window.sadDesktop?.start === "function" && typeof require === "undefined"'), true)
      assert.equal(await contents.executeJavaScript(`fetch(${JSON.stringify(MEDIA_BASE + 'smoke-missing')}).then(response => response.status)`), 404)
      assert.equal(ctx.get('std:server'), undefined)
      assert.ok(!process.getActiveResourcesInfo().includes('TCPServerWrap'))
    }
  },
})

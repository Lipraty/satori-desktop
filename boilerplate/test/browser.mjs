import assert from 'node:assert/strict'
import { once } from 'node:events'
import Electron from '@satoriapp/electron'
import { Context } from 'cordis'

// Load the HTTP site without a desktop preload, native bridge or direct RPC calls.
const ctx = new Context()
const { TEST_WEB_URL: url, TEST_WEB_MODE: mode } = process.env

async function waitFor(page, selector, text = '') {
  await page.executeJavaScript(`new Promise((resolve, reject) => {
    const selector = ${JSON.stringify(selector)}
    const observer = new MutationObserver(check)
    const timeout = setTimeout(() => {
      observer.disconnect()
      reject(new Error('Waiting for ' + selector + ': ' + document.body.innerText))
    }, 5000)
    function check() {
      const element = document.querySelector(selector)
      if (!element?.innerText.includes(${JSON.stringify(text)})) return
      clearTimeout(timeout)
      observer.disconnect()
      resolve()
    }
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    check()
  })`)
}

async function run() {
  await ctx.use(Electron)
  const { webContents: page } = ctx.get('electron:windows').open({ url, show: false })
  await once(page, 'did-finish-load')
  const message = '你好, Satori!'
  if (mode === 'send') {
    await waitFor(page, 'main section [role="status"]', 'Connected')
    await page.executeJavaScript(`document.querySelector('[aria-label="New chat"]').click()`)
    await waitFor(page, 'dialog[open] select:enabled')
    await page.executeJavaScript(`document.querySelector('dialog[open] input').focus()`)
    await page.insertText('peer')
    await waitFor(page, 'dialog[open] button[type="submit"]:enabled')
    await page.executeJavaScript(`document.querySelector('dialog[open] button[type="submit"]').click()`)
    await waitFor(page, 'textarea:enabled')
    await page.executeJavaScript(`document.querySelector('textarea').focus()`)
    await page.insertText(message)
    await waitFor(page, 'button[aria-label="Send"]:enabled')
    await page.executeJavaScript(`document.querySelector('button[aria-label="Send"]').click()`)
    await waitFor(page, '[aria-label="Message from Echo Bot"]', message)
  } else {
    await waitFor(page, 'main section [role="status"]', 'Offline')
  }
  await waitFor(page, '[aria-label="Messages"]', 'Echo: ' + message)
  const rows = await page.executeJavaScript(`Array.from(document.querySelectorAll('[aria-label="Messages"] .message-content'), node => node.innerText)`)
  if (mode === 'send') {
    assert.deepEqual(rows, [message, 'Echo: ' + message])
    await page.executeJavaScript(`document.querySelector('[aria-label="Message from Echo Bot"]')
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))`)
    await waitFor(page, '[role="menu"]', 'Hide from history')
    await page.executeJavaScript(`[...document.querySelectorAll('[role="menuitem"]')]
      .find(item => item.innerText === 'Hide from history').click()`)
    await waitFor(page, '[aria-label="Messages"] li:only-child', 'Echo: ' + message)
  } else {
    assert.deepEqual(rows, ['Echo: ' + message])
  }
}

// Electron emits ready only after its main module has finished loading.
run().then(() => ctx.get('electron:app').exit(0), error => {
  console.error(error)
  ctx.get('electron:app').exit(1)
})

import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { Context } from 'cordis'
import { matchesTargetDocument } from '../src/main/target-document.ts'
import { ipcMain, openedUrls } from './fixtures/electron.mjs'

const fixture = new URL('./fixtures/electron.mjs', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'electron' ? { url: fixture, shortCircuit: true } : next(specifier, context)
  },
})
const { ElectronApp } = await import('../src/main/app.ts')
const { ElectronIpc } = await import('../src/main/ipc.ts')
const { ElectronShell } = await import('../src/main/shell.ts')
hooks.deregister()

test('HTTP document trust allows fragments but rejects other origins, credentials, and malformed URLs', () => {
  const target = new URL('http://localhost:5173/view?mode=desktop')
  assert.equal(matchesTargetDocument(target, target.href + '#plugins'), true)
  assert.equal(matchesTargetDocument(target, 'http://127.0.0.1:5173/view?mode=desktop'), false)
  assert.equal(matchesTargetDocument(target, 'http://user@localhost:5173/view?mode=desktop'), false)
  assert.equal(matchesTargetDocument(target, 'not a URL'), false)
})

test('different local files and remote file hosts do not share document trust', () => {
  const target = new URL('file:///app/index.html')
  assert.equal(matchesTargetDocument(target, 'file:///app/other.html'), false)
  assert.equal(matchesTargetDocument(target, 'file://other-host/app/index.html'), false)
})

test('app-managed protocol documents reject a different port', () => {
  const target = new URL('sad-ui://app/index.html')
  assert.equal(matchesTargetDocument(target, 'sad-ui://app:8080/index.html'), false)
})

test('electron:shell opens only external HTTP and HTTPS URLs', async (t) => {
  const root = new Context()
  t.after(root.fiber.dispose)
  await root.use(ElectronApp)
  await root.use(ElectronShell)

  const { shell } = root.electron
  await shell.openExternal('https://example.com')
  await shell.openExternal('http://example.com/path?q=value')
  await assert.rejects(shell.openExternal(null), /only open external HTTP and HTTPS URLs/)
  await assert.rejects(shell.openExternal('/relative'), /only open external HTTP and HTTPS URLs/)
  await assert.rejects(shell.openExternal('javascript:alert(1)'), /only open external HTTP and HTTPS URLs/)
  assert.deepEqual(openedUrls, ['https://example.com/', 'http://example.com/path?q=value'])
})

test('IPC rejects untrusted senders and disposing a caller keeps other listeners', async (t) => {
  const root = new Context()
  t.after(root.fiber.dispose)
  await root.use(ElectronApp)
  root.provide('electron:windows', { isOwnedFrame: (event) => event.trusted === true })
  await root.use(ElectronIpc)

  const route = 'test:echo'
  const channel = 'test:event'
  const trusted = { trusted: true }
  const received = []
  const other = root.inject(['electron:ipc'], (ctx) => {
    ctx.electron.ipc.on(channel, () => received.push('other'))
  })
  const owner = root.inject(['electron:ipc'], (ctx) => {
    ctx.electron.ipc.handle(route, (_event, value) => value)
    ctx.electron.ipc.on(channel, () => received.push('owner'))
  })
  await Promise.all([other, owner])

  await assert.rejects(ipcMain.invoke(route, {}), /untrusted frame/)
  assert.equal(await ipcMain.invoke(route, trusted, 'hello'), 'hello')
  ipcMain.emit(channel, {})
  ipcMain.emit(channel, trusted)

  await owner.dispose()
  await assert.rejects(ipcMain.invoke(route, trusted), /No handler registered/)
  ipcMain.emit(channel, trusted)
  assert.deepEqual(received, ['other', 'owner', 'other'])
})

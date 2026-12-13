import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app, dialog, protocol, type CustomScheme } from 'electron'

/** Run synchronously before Electron emits ready. */
export function initialize(schemes: CustomScheme[] = []) {
  const override = app.commandLine.getSwitchValue('user-data-dir')
  const home = override ? resolve(override) : app.isPackaged
    ? app.getPath('userData')
    : join(app.getPath('appData'), `${app.getName()} Development`)

  const sessionData = `${home}.session`
  mkdirSync(sessionData, { recursive: true })
  // Chromium may create singleton files when taking the lock. Keep those and
  // session files outside the project so first-run setup can publish Home atomically.
  app.setPath('userData', sessionData)
  const primary = app.requestSingleInstanceLock()
  if (primary) {
    mkdirSync(home, { recursive: true })
    app.setPath('userData', home)
    app.setPath('sessionData', sessionData)
    app.setAppLogsPath(join(sessionData, 'logs'))
    if (schemes.length) protocol.registerSchemesAsPrivileged(schemes)
  } else {
    app.quit()
  }
  return { app, dialog, home, primary }
}

/** Report a startup error even if Electron has not emitted ready. */
export function reportEarlyFailure(title: string, message: string): void {
  dialog.showErrorBox(title, message)
  app.exit(1)
}

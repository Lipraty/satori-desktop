import { join, resolve } from 'node:path'
import { DESKTOP_SCHEMES } from '@satoriapp/ui/schemes'
import { initialize, quitAfter, reportEarlyFailure } from '@satoriapp/electron/early'
import { createProject, lastBackup, migrateProject, projectStatus, recoverProject, repairProject, restoreProject, updatePackage } from './home.mjs'
import { startProject } from './start.mjs'

// Scheme privileges are registered synchronously during Electron's early phase.
try {
  const host = initialize(DESKTOP_SCHEMES)
  if (host.primary) void launch(host).catch((error) => showRecovery(host, error))
} catch (error) {
  console.error('Could not initialize Electron:', error)
  reportEarlyFailure('Could not initialize Satori Desktop', String(error))
}

function relaunch(app) {
  const maintenance = /^--launcher-(?:update|version|repair(?:-online)?|migrate(?:-online)?|restore)(?:=|$)/
  app.relaunch({ args: process.argv.slice(1).filter((argument) => !maintenance.test(argument)) })
  app.exit(0)
}

async function launch(host) {
  const { app, home } = host
  if (!app.isPackaged) {
    const project = resolve(app.getAppPath(), '../boilerplate')
    const { prepareDevelopment } = await import('../build/develop.mjs')
    await prepareDevelopment(project, home)
    return startProject(home, project, quitAfter)
  }
  const command = app.commandLine
  const bundle = join(process.resourcesPath, 'project-bundle')
  await recoverProject(home)
  const state = await projectStatus(home)
  if (command.hasSwitch('launcher-restore')) {
    const backup = await lastBackup(home)
    if (!backup) throw new Error('There is no previous project installation to restore.')
    if (await restoreProject(home, backup)) {
      await app.whenReady()
      host.dialog.showErrorBox('Previous project restored', `Use the previous Satori Desktop release with this Home, or start again and explicitly retry migration.\n\n${home}`)
      app.exit(0)
    } else relaunch(app)
    return
  }
  if (state === 'legacy' || (state === 'paused' && (command.hasSwitch('launcher-migrate') || command.hasSwitch('launcher-migrate-online')))) {
    await migrateProject(home, bundle, { offline: !command.hasSwitch('launcher-migrate-online') })
    relaunch(app)
    return
  }
  if (state === 'paused') throw new Error('Legacy Home migration has been paused. Use the previous desktop release or choose to retry migration.')
  if (command.hasSwitch('launcher-update')) {
    await updatePackage(home, command.getSwitchValue('launcher-update'), command.getSwitchValue('launcher-version'))
    relaunch(app)
    return
  }
  if (command.hasSwitch('launcher-repair') || command.hasSwitch('launcher-repair-online')) {
    await repairProject(home, bundle, { offline: !command.hasSwitch('launcher-repair-online') })
    relaunch(app)
    return
  }
  if (state === 'empty') {
    await createProject(home, bundle)
    relaunch(app)
    return
  }
  return startProject(home, home, quitAfter)
}

async function showRecovery(host, error) {
  const { app, dialog, home } = host
  console.error('Could not start Satori Desktop:', error)
  try {
    await app.whenReady()
    const detail = `${String(error)}\n\nProject: ${home}`
    const choices = [{ label: 'Quit' }]
    if (app.isPackaged) {
      const state = await projectStatus(home).catch(() => 'existing')
      const bundle = join(process.resourcesPath, 'project-bundle')
      if (state === 'legacy' || state === 'paused') {
        choices.push({ label: 'Migrate offline', action: () => migrateProject(home, bundle) })
        choices.push({ label: 'Migrate online', action: () => migrateProject(home, bundle, { offline: false }) })
      } else if (state === 'existing') {
        choices.push({ label: 'Repair offline', action: () => repairProject(home, bundle) })
        choices.push({ label: 'Repair online', action: () => repairProject(home, bundle, { offline: false }) })
      }
      const backup = await lastBackup(home).catch(() => undefined)
      if (backup) choices.push({ label: 'Restore previous installation', action: () => restoreProject(home, backup) })
    }
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: 'Satori Desktop recovery',
      message: 'Could not start the project',
      detail,
      buttons: choices.map(({ label }) => label),
      cancelId: 0,
      defaultId: 0,
    })
    const choice = choices[response]
    if (!choice?.action) return app.exit(1)
    await recoverProject(home)
    if (await choice.action() === true) {
      dialog.showErrorBox('Previous project restored', `Use the previous Satori Desktop release or explicitly retry migration.\n\n${home}`)
      app.exit(0)
      return
    }
    relaunch(app)
  } catch (recovery) {
    console.error('Recovery failed:', recovery)
    dialog.showErrorBox('Satori Desktop recovery failed', `${String(recovery)}\n\nProject: ${home}`)
    app.exit(1)
  }
}

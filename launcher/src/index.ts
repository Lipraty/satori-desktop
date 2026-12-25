import { resolve } from 'node:path'
import { initialize, reportEarlyFailure } from '@satoriapp/electron/early'
import { DESKTOP_SCHEMES } from '@satoriapp/ui/schemes'
import { installProject } from './project.mjs'
import { startProject } from './start.mjs'

try {
  const host = initialize(DESKTOP_SCHEMES)
  if (host.primary) await launch(host)
} catch (error) {
  console.error(error)
  reportEarlyFailure('Could not initialize Satori Desktop', String(error))
}

async function launch({ app, home }: ReturnType<typeof initialize>) {
  function fail(error: unknown) {
    console.error(error)
    reportEarlyFailure('Could not start Satori Desktop', `${error}\n\nProject: ${home}`)
  }

  try {
    let project = home
    if (!app.isPackaged) {
      project = resolve(app.getAppPath(), '../boilerplate')
      const { prepareDevelopment } = await import('../build/develop.mjs')
      await prepareDevelopment(project, home)
    } else if (await installProject(home, process.resourcesPath)) {
      app.relaunch()
      app.exit(0)
      return
    }

    // Start Include before Main returns, but let Electron emit ready while plugins settle.
    const { ready } = await startProject(home, project)
    void ready.catch(fail)
  } catch (error) {
    fail(error)
  }
}

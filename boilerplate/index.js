import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import Fs from '@cordisjs/fs'
import NodeFs from '@cordisjs/fs-node'
import { ConfigTreeServer } from '@satoriapp/config'
import { Context } from 'cordis'
import { refinements } from './schema.js'

export async function start({ home = import.meta.dirname } = {}) {
  const directory = resolve(home)
  const path = join(directory, 'satori.yml')
  const migration = join(directory, '.satori-migrate')
  if (!existsSync(path)) {
    if (directory === import.meta.dirname) throw new Error(`Missing project configuration: ${path}`)
    const { initialize } = await import('./initialize.js')
    await initialize(directory)
  } else if (existsSync(migration)) {
    const { migrateConfig } = await import('./migrate.js')
    await migrateConfig(path, { desktop: true })
    await rm(migration)
  }

  const ctx = new Context()
  let stopping
  const close = () => stopping ??= ctx.fiber.dispose()
  try {
    await ctx.use(Fs, { baseUrl: pathToFileURL(directory + sep).href })
    await ctx.use(NodeFs)
    ctx.inject(['electron:app'], scope => {
      const app = scope.get('electron:app')
      app.onBeforeQuit(event => {
        event.preventDefault()
        if (!stopping) void close().then(() => app.quit(), () => app.exit(1))
      })
    })
    const tree = await ctx.use(ConfigTreeServer, { initial: [], plugins: refinements, packageBase: import.meta.url })
    if (!tree) throw new Error('Could not open the project configuration.')
    await tree.settle()
    return { ctx, close }
  } catch (error) {
    await close()
    throw error
  }
}

if (import.meta.main) {
  const home = process.env.SAD_DATA_DIR ?? (process.argv.includes('--dev') ? '.satori' : import.meta.dirname)
  const { ctx, close } = await start({ home })
  const listener = ctx.get('std:server')
  if (listener) console.log(`Listening on ${listener.publicUrl}`)
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}

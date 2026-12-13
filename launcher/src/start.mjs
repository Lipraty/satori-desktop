import { createRequire } from 'node:module'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

// Same bootstrap as the Cordis CLI, but retain the root for shutdown and
// propagate startup failures to recovery. Resolve everything from the project.
export async function startProject(home, project = home, registerShutdown) {
  const require = createRequire(join(project, 'package.json'))
  const load = name => import(/* @vite-ignore */ pathToFileURL(require.resolve(name)).href)
  const [{ Context }, { default: Fs }, { default: NodeFs }, { default: Include }] = await Promise.all([
    load('cordis'), load('@cordisjs/fs'), load('@cordisjs/fs-node'), load('@cordisjs/include'),
  ])
  const ctx = new Context()
  try {
    registerShutdown?.(ctx.fiber.dispose)
    await ctx.use(Fs, { baseUrl: pathToFileURL(home + sep).href })
    await ctx.use(NodeFs)
    const root = await ctx.use(Include, { path: './cordis.yml' })
    await root.settle()
    return ctx
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

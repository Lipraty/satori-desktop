import { createRequire } from 'node:module'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

// Load every runtime dependency from the project Home, not from the Launcher.
export async function startProject(home, project = home) {
  const require = createRequire(join(project, 'package.json'))
  const load = name => import(/* @vite-ignore */ pathToFileURL(require.resolve(name)).href)
  const [{ Context }, { default: Fs }, { default: NodeFs }, { default: Include }] = await Promise.all([
    load('cordis'), load('@cordisjs/fs'), load('@cordisjs/fs-node'), load('@cordisjs/include'),
  ])
  const ctx = new Context()
  const fail = async error => {
    await ctx.fiber.dispose()
    throw error
  }
  try {
    await ctx.use(Fs, { baseUrl: pathToFileURL(home + sep).href })
    await ctx.use(NodeFs)
    const root = await ctx.use(Include, { path: './cordis.yml' })
    return { ctx, ready: root.settle().catch(fail) }
  } catch (error) {
    return fail(error)
  }
}

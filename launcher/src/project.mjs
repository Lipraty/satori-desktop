import { cp, mkdtemp, readdir, rename, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { bundleReceipt, readJson, stat, yarn } from './yarn.mjs'

// Only an empty Home can be initialized. Never replace an incomplete user project.
export async function installProject(home, resources) {
  if (await stat(join(home, 'cordis.yml')) && await stat(join(home, 'package.json'))) return false
  if ((await readdir(home)).length) throw new Error('The project is incomplete. Check package.json and cordis.yml.')
  const bundle = join(resources, 'project-bundle')
  if ((await readJson(join(bundle, bundleReceipt))).version !== 1)
    throw new Error(`No supported offline project Bundle at ${bundle}`)

  const stage = await mkdtemp(`${home}.launcher-stage-`)
  try {
    await cp(bundle, stage, { recursive: true })
    await yarn(stage, ['install', '--immutable', '--immutable-cache'], {
      release: join(resources, 'yarn.cjs'), offline: true,
    })
    await rmdir(home)
    await rename(stage, home)
    return true
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

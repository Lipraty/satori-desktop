import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PluginMetadata } from './index.ts'

// Satori core advertises these package patterns. Subpath exports such as
// adapter-foo/login are separate components, not additional adapters.
export function isAdapter(name: string) {
  return /^(?:@[^/]+\/adapter-|satori-adapter-|@[^/]+\/satori-adapter-)[^/]+$/.test(name)
}

export const packageRoot = /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/

export async function readMetadata(path: string, name: string): Promise<PluginMetadata | undefined> {
  let metadata
  try {
    metadata = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  const adapter = typeof metadata?.cordis?.adapter === 'boolean' ? metadata.cordis.adapter : isAdapter(name)
  if (!adapter && !metadata?.cordis && !/^(?:@[^/]+\/)?(?:cordis|satori)-plugin-/.test(name)) return
  const provides = metadata?.cordis?.service?.implements
  return {
    label: typeof metadata?.displayName === 'string' ? metadata.displayName : name,
    adapter,
    group: metadata?.cordis?.group === true,
    provides: Array.isArray(provides) ? provides.filter(item => typeof item === 'string') : undefined,
  }
}

async function folders(path: string) {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
      .map(entry => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Discovery must not execute the code of every installed package. */
export async function discover(base: URL) {
  const catalog = new Map<string, PluginMetadata>()
  if (base.protocol !== 'file:') return catalog
  const modules = fileURLToPath(new URL('node_modules/', base))
  const names: string[] = []
  for (const name of await folders(modules)) {
    if (name.startsWith('@')) {
      for (const child of await folders(join(modules, name))) names.push(name + '/' + child)
    } else names.push(name)
  }
  await Promise.all(names.filter(name => packageRoot.test(name)).map(async name => {
    const metadata = await readMetadata(join(modules, name, 'package.json'), name)
    if (metadata) catalog.set(name, metadata)
  }))
  return catalog
}

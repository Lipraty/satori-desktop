import { cp, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readJson, releasePath, writeJson, yarn } from '../src/yarn.mjs'

// Run with Node before yarn install; only the sibling packages' built lib is needed.
const root = resolve(import.meta.dirname, '../..')
const { packageManager, resolutions } = await readJson(join(root, 'package.json'))
const sources = {
  '@satorijs/protocol': '../satori/packages/protocol',
  '@satorijs/element': '../satori/packages/element',
  '@satorijs/core': '../satori/packages/core',
  '@satorijs/adapter-satori': '../satori/adapters/satori',
  '@satorijs/plugin-server': '../satori/packages/server',
  '@cordisjs/database': '../database/packages/core',
  '@cordisjs/database-sqlite': '../database/packages/sqlite',
  '@cordisjs/muon': '../muon',
}
const output = join(root, '.yarn/satori-packages')
await mkdir(output, { recursive: true })
const work = await mkdtemp(join(output, '.pack-'))
try {
  const archives = []
  for (const [name, path] of Object.entries(sources)) {
    const source = resolve(root, path)
    const manifest = await readJson(join(source, 'package.json'))
    if (manifest.name !== name) throw new Error(`Expected ${name} at ${source}`)
    const stage = join(work, String(archives.length))
    await mkdir(stage)
    await cp(join(source, 'lib'), join(stage, 'lib'), { recursive: true })
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (entry.isFile() && /^(?:readme|license|notice|copying)(?:\.|$)/i.test(entry.name)) {
        await cp(join(source, entry.name), join(stage, entry.name))
      }
    }
    await writeJson(join(stage, 'package.json'), { ...manifest, files: ['lib'] })
    await writeFile(join(stage, 'yarn.lock'), '')
    const archive = join(work, `${archives.length}.tgz`)
    await yarn(stage, ['pack', '--out', archive], { release: join(root, releasePath(packageManager)), offline: true, build: true })
    archives.push([archive, join(root, resolutions[name].slice('file:'.length))])
  }
  // Yarn hashes file tarballs during resolution, so changed builds get new lock entries.
  for (const [archive, target] of archives) await rename(archive, target)
} finally {
  await rm(work, { recursive: true, force: true })
}

import { spawn } from 'node:child_process'
import { access, lstat, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const bundleReceipt = '.satori-bundle.json'
export const manifestName = 'package.json'
export const lockName = 'yarn.lock'
export const yarnRc = '.yarnrc.yml'
export const dependencyFields = ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies']

export async function ifMissing(operation) {
  try {
    return await operation
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

export const stat = (path) => ifMissing(lstat(path))
export const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'))
export const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n')

export function releasePath(manager) {
  const version = /^yarn@(\d+\.\d+\.\d+)(?:\+.*)?$/.exec(manager)?.[1]
  if (!version) throw new Error(`Unsupported project package manager: ${manager ?? '(missing)'}`)
  return join('.yarn', 'releases', `yarn-${version}.cjs`)
}

export async function yarn(project, args, { release, offline = false, build = false, arch, platform } = {}) {
  release ??= join(project, releasePath((await readJson(join(project, manifestName))).packageManager))
  await access(release).catch((error) => {
    throw new Error(`Cannot read bundled Yarn at ${release}`, { cause: error })
  })
  const env = { ...process.env }
  // Lifecycle/shell overrides from the Yarn that launched the build do not belong to the project.
  for (const name of Object.keys(env)) {
    if (name.startsWith('YARN_')) delete env[name]
  }
  Object.assign(env, {
    ELECTRON_RUN_AS_NODE: '1',
    YARN_IGNORE_PATH: '1',
    YARN_ENABLE_TELEMETRY: '0',
    YARN_NODE_LINKER: 'node-modules',
    YARN_ENABLE_GLOBAL_CACHE: '0',
    YARN_ENABLE_MIRROR: '1',
    YARN_CACHE_FOLDER: join(project, '.yarn', 'cache'),
    YARN_INSTALL_STATE_PATH: join(project, '.yarn', 'install-state.gz'),
    YARN_ENABLE_IMMUTABLE_INSTALLS: '0',
    YARN_ENABLE_NETWORK: offline ? '0' : '1',
    ...(build ? {} : {
      // Yarn changes cache filenames if mirror mode differs from the build.
      // Keep its mirror project-local; installation uses only the shipped cache.
      YARN_GLOBAL_FOLDER: join(project, '.yarn', 'global'),
    }),
    ...(process.versions.electron ? {
      npm_config_runtime: 'electron',
      npm_config_target: process.versions.electron,
      npm_config_disturl: 'https://electronjs.org/headers',
      npm_config_arch: arch ?? process.arch,
      npm_config_platform: platform ?? process.platform,
    } : {}),
  })
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [release, ...args], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let output = ''
    const log = (chunk) => {
      process.stderr.write(chunk)
      output = (output + chunk).slice(-16_384)
    }
    child.stdout.setEncoding('utf8').on('data', log)
    child.stderr.setEncoding('utf8').on('data', log)
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`Yarn ${args.join(' ')} failed (${signal ?? code}).\n${output.trim()}`))
    })
  })
}

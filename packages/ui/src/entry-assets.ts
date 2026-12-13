import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const mime: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
}

export function uiAssetContentType(file: string): string {
  return mime[extname(file).toLowerCase()] ?? 'application/octet-stream'
}

interface Output {
  file: string
  isEntry?: boolean
  imports?: string[]
  dynamicImports?: string[]
  css?: string[]
  assets?: string[]
}

function isWithin(root: string, path: string): boolean {
  const name = relative(root, path)
  return !!name && !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`)
}

function assertRelativeAsset(file: string): void {
  if (typeof file !== 'string' || /[%\\\u0000-\u001f\u007f]/.test(file)
    || file.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':')))
    throw new Error(`Invalid UI asset path: ${file}`)
}

export function encodeUiAssetPath(file: string): string {
  return file.split('/').map(encodeURIComponent).join('/')
}

function readAsset(root: string, file: string): Buffer<ArrayBuffer> {
  assertRelativeAsset(file)
  const path = realpathSync(join(root, file))
  if (!isWithin(root, path))
    throw new Error(`UI asset escapes its output root: ${file}`)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!fstatSync(fd).isFile())
      throw new Error(`UI asset is not a regular file: ${file}`)
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

export interface UiEntryAssets {
  readonly version: string
  readonly entry: string
  readonly css: readonly string[]
  readonly files: ReadonlyMap<string, Buffer<ArrayBuffer>>
}

/** A plain ESM file needs no manifest. A Vite build declares the exact graph that may be served. */
export function readUiEntryAssets(url: URL): UiEntryAssets {
  if (url.search || url.hash)
    throw new TypeError('A UI entry file URL cannot contain a query or fragment.')
  const filename = fileURLToPath(url)
  const entry = basename(filename)
  if (!/\.m?js$/.test(entry))
    throw new TypeError('A UI entry must point to a browser JavaScript module.')
  const directory = dirname(filename)
  if (!lstatSync(directory).isDirectory())
    throw new Error(`UI entry output root is not a directory: ${directory}`)
  const root = realpathSync(directory)
  const files = new Map<string, Buffer<ArrayBuffer>>()
  const css = new Set<string>()
  const add = (file: string) => {
    if (!files.has(file)) files.set(file, readAsset(root, file))
  }

  // Use only the entry's reachable outputs, never mount or list the entire dist directory.
  let manifest: Record<string, Output> | undefined
  try {
    manifest = JSON.parse(readAsset(root, '.vite/manifest.json').toString()) as Record<string, Output>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (manifest) {
    const main = Object.keys(manifest).find(key => manifest[key].isEntry && manifest[key].file === entry)
    if (main === undefined) throw new Error(`UI entry is not in its build manifest: ${entry}`)
    const seen = new Set<string>()
    function visit(key: string) {
      if (seen.has(key)) return
      seen.add(key)
      if (!Object.hasOwn(manifest!, key)) throw new Error(`Missing UI build output: ${key}`)
      const output = manifest![key]
      add(output.file)
      // Load dependency CSS before the importing component's CSS.
      for (const dependency of output.imports ?? []) visit(dependency)
      for (const file of output.css ?? []) {
        if (!file.endsWith('.css')) throw new Error(`Invalid UI stylesheet: ${file}`)
        add(file)
        css.add(file)
      }
      for (const file of output.assets ?? []) add(file)
      for (const dependency of output.dynamicImports ?? []) visit(dependency)
    }
    visit(main)
  } else {
    add(entry)
  }

  // Include names and stylesheet order, not mtimes or the absolute installation path.
  const version = createHash('sha256').update(JSON.stringify([entry, [...css]]))
  for (const file of [...files.keys()].sort()) {
    version.update(JSON.stringify(file)).update(createHash('sha256').update(files.get(file)!).digest())
  }
  return { version: version.digest('hex'), entry, css: [...css], files }
}

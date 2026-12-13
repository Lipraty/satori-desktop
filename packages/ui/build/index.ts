import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { build, normalizePath } from 'vite'
import { bundleOptions, entryBuildOptions, shared } from './options.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const runtimeDirectory = '_sad-runtime'
const imports = Object.fromEntries(Object.entries(shared).map(([name, file]) => [name, `/${runtimeDirectory}/${file}.js`]))
const importMap = JSON.stringify({ imports })
export const uiImportMapCspHash = `'sha256-${createHash('sha256').update(importMap).digest('base64')}'`

export interface UiEntryBuildOptions {
  root: string
  /** Keys become dist/<key>.js. Values are relative to the package root. */
  entries: Readonly<Record<string, string>>
}

/** Compile a package's browser entries independently of any host. */
export async function buildUiEntries({ root, entries }: UiEntryBuildOptions): Promise<void> {
  const input = Object.fromEntries(Object.entries(entries).map(([name, source]) => {
    if (!/^[\w-]+$/.test(name)) throw new Error(`Invalid UI entry output name: ${name}`)
    return [name, resolve(root, source)]
  }))
  await build(entryBuildOptions(root, input))
}

/** Build the single browser document and shared runtime used by both Web and Desktop. */
export async function buildWeb(output = join(root, 'dist/web')): Promise<void> {
  const inputPrefix = `${normalizePath(resolve(root, '__sad-shared-runtime__'))}/`
  const entry = Object.fromEntries(Object.entries(shared).map(([specifier, file]) => [file, inputPrefix + specifier]))
  entry.browser = join(root, 'ui/browser.ts')
  const result = await build({
    ...bundleOptions,
    root,
    plugins: [vue(), {
      name: 'sad:shared-runtime-inputs',
      resolveId(id) {
        const path = normalizePath(id)
        if (path.startsWith(inputPrefix)) return `\0${path.slice(inputPrefix.length)}`
      },
      load(id) {
        const specifier = id.slice(1)
        if (!id.startsWith('\0') || !Object.hasOwn(shared, specifier)) return
        const exports = `export * from ${JSON.stringify(specifier)};`
        return specifier === '@satoriapp/rpc' ? `${exports} export { default } from ${JSON.stringify(specifier)};` : exports
      },
    }],
    build: {
      write: false,
      cssCodeSplit: false,
      lib: { entry, formats: ['es'], cssFileName: 'runtime', fileName: (_format, name) => `${name}.js` },
      rolldownOptions: {
        output: { chunkFileNames: 'assets/[name]-[hash].js', assetFileNames: 'assets/[name]-[hash][extname]' },
      },
    },
  })
  const generated = Array.isArray(result) ? result[0] : result
  if (!('output' in generated)) throw new Error('Expected a generated shared UI runtime bundle.')
  const writes = generated.output.map(async file => {
    const path = join(output, runtimeDirectory, file.fileName)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, file.type === 'chunk' ? file.code : file.source)
  })
  const template = await readFile(new URL('./index.html', import.meta.url), 'utf8')
  const css = generated.output.filter(file => file.fileName.endsWith('.css'))
    .map(file => `<link rel="stylesheet" href="/${runtimeDirectory}/${file.fileName}">`).join('\n    ')
  const html = template.replace('%SCRIPT_HASH%', uiImportMapCspHash)
    .replace('%IMPORT_MAP%', importMap)
    .replace('%STYLESHEETS%', css)
  await mkdir(output, { recursive: true })
  await Promise.all([...writes, writeFile(join(output, 'index.html'), html)])
}

// A workspace build list, not a runtime plugin catalog. Published plugins can
// use buildUiEntries (or equivalent tooling) without being listed here.
if (import.meta.main) {
  const packages = new URL('../../', import.meta.url)
  const entries = {
    chat: { index: 'ui/index.ts', person: 'ui/person.ts' },
    'adapter-crossgram-qqnt': { index: 'ui/index.ts', login: 'ui/login.ts' },
    config: { network: 'ui/network/index.ts', settings: 'ui/settings/index.ts' },
  } satisfies Record<string, Record<string, string>>
  await Promise.all(Object.entries(entries).map(([name, entries]) => buildUiEntries({
    root: fileURLToPath(new URL(`${name}/`, packages)), entries,
  })))
  await build({
    configFile: false,
    root,
    publicDir: false,
    logLevel: 'warn',
    build: {
      target: 'node24',
      lib: { entry: join(root, 'src/electron/preload.ts'), formats: ['cjs'], fileName: () => 'preload.cjs' },
      rolldownOptions: { external: ['electron'] },
    },
  })
  await buildWeb()
}

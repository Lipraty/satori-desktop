import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { build, normalizePath } from 'vite'
import { bundleOptions, entryBuildOptions, shared } from './options.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const runtimeDirectory = '_sad-runtime'

export function sharedModule(specifier: string) {
  const exports = `export * from ${JSON.stringify(specifier)};`
  return specifier === '@satoriapp/rpc' ? `${exports} export { default } from ${JSON.stringify(specifier)};` : exports
}

export async function renderDocument(entries: Map<string, string>, styles: string[], hmr?: string) {
  const imports = Object.fromEntries(Object.entries(shared).map(([name, file]) => [name, entries.get(file)]))
  const importMap = JSON.stringify({ imports })
  const hash = createHash('sha256').update(importMap).digest('base64')
  const scripts = hmr ? ['/@vite/client', entries.get('browser')] : [entries.get('browser')]
  const template = await readFile(new URL('./index.html', import.meta.url), 'utf8')
  return template.replace('%SCRIPT_HASH%', `'sha256-${hash}'`)
    .replace('%IMPORT_MAP%', importMap)
    .replace('%HMR%', hmr ? ` ${hmr}` : '')
    .replace('%STYLESHEETS%', styles.map(href => `<link rel="stylesheet" href="${href}">`).join('\n    '))
    .replace('%SCRIPTS%', scripts.map(src => `<script type="module" src="${src}"></script>`).join('\n    '))
}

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
    resolve: { ...bundleOptions.resolve, tsconfigPaths: true },
    plugins: [vue(), tailwindcss(), {
      name: 'sad:shared-runtime-inputs',
      resolveId(id) {
        const path = normalizePath(id)
        if (path.startsWith(inputPrefix)) return `\0${path.slice(inputPrefix.length)}`
      },
      load(id) {
        const specifier = id.slice(1)
        if (!id.startsWith('\0') || !Object.hasOwn(shared, specifier)) return
        return sharedModule(specifier)
      },
    }],
    build: {
      outDir: resolve(output, runtimeDirectory),
      emptyOutDir: false,
      cssCodeSplit: false,
      lib: { entry, formats: ['es'], cssFileName: 'runtime', fileName: (_format, name) => `${name}-[hash].js` },
      rolldownOptions: {
        output: { chunkFileNames: 'assets/[name]-[hash].js', assetFileNames: 'assets/[name]-[hash][extname]' },
      },
    },
  })
  const generated = Array.isArray(result) ? result[0] : result
  if (!('output' in generated)) throw new Error('Expected a generated shared UI runtime bundle.')
  const entries = new Map<string, string>()
  const styles: string[] = []
  for (const file of generated.output) {
    const url = `/${runtimeDirectory}/${file.fileName}`
    if (file.type === 'chunk' && file.isEntry) entries.set(file.name, url)
    if (file.fileName.endsWith('.css')) styles.push(url)
  }
  const html = await renderDocument(entries, styles)
  await writeFile(join(output, 'index.html'), html)
}

// A workspace build list, not a runtime plugin catalog. Published plugins can
// use buildUiEntries (or equivalent tooling) without being listed here.
if (import.meta.main) {
  const packages = new URL('../../', import.meta.url)
  const entries = {
    chat: { index: 'ui/index.ts', person: 'ui/person.ts' },
    'reply-suggestions': { index: 'ui/index.ts' },
    'im/packages/qqnt': { index: 'ui/index.ts', login: 'ui/login.ts' },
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

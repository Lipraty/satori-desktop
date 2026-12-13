import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'
import { readUiEntryAssets, type UiEntryAssets } from '../src/entry-assets.ts'
import { entryBuildOptions } from './options.ts'

/** Watch one declaration source; publish only a complete Vite output graph. */
export async function watchUiEntry(url: URL, signal: AbortSignal, publish: (assets: UiEntryAssets) => void) {
  signal.throwIfAborted()
  if (url.search || url.hash) throw new TypeError('A UI entry file URL cannot contain a query or fragment.')
  const source = fileURLToPath(url)
  const outDir = await mkdtemp(join(tmpdir(), 'satori-ui-dev-'))
  const entry = pathToFileURL(join(outDir, 'index.js'))
  const closed = Promise.withResolvers<void>()
  const close = () => closed.resolve()
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    const watcher = await build(entryBuildOptions(dirname(source), { index: source }, {
      outDir,
      emptyOutDir: true,
      watch: {},
      minify: false,
      sourcemap: 'inline',
    }, [{
      name: 'sad:publish-ui-entry',
      writeBundle() {
        if (!signal.aborted) publish(readUiEntryAssets(entry))
      },
    }]))
    if (Array.isArray(watcher) || !('close' in watcher)) throw new Error('Expected a development UI build watcher.')
    try { await closed.promise } finally { await watcher.close() }
  } finally {
    signal.removeEventListener('abort', close)
    await rm(outDir, { recursive: true, force: true })
  }
}

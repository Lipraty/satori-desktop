import { fileURLToPath } from 'node:url'
import { build } from 'vite'

await build({
  configFile: false,
  root: fileURLToPath(new URL('../', import.meta.url)),
  publicDir: false,
  clearScreen: false,
  logLevel: 'warn',
  build: {
    target: 'node24',
    // The native UI entry and its assets share this output directory.
    emptyOutDir: false,
    lib: {
      entry: fileURLToPath(new URL('../src/preload.ts', import.meta.url)),
      formats: ['cjs'],
      fileName: () => 'preload.cjs',
    },
    rolldownOptions: { external: ['electron'] },
  },
})

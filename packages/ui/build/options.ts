import vue from '@vitejs/plugin-vue'
import type { BuildOptions, InlineConfig, Plugin } from 'vite'

export const shared: Readonly<Record<string, string>> = {
  vue: 'vue',
  'vue-router': 'vue-router',
  cordis: 'cordis',
  '@satoriapp/ui': 'ui',
  '@satoriapp/config/editor': 'config-editor',
  '@satoriapp/rpc': 'rpc',
}

export const bundleOptions = {
  configFile: false,
  base: './',
  publicDir: false,
  resolve: { dedupe: ['vue', 'vue-router', 'cordis'] },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  clearScreen: false,
  logLevel: 'warn',
} satisfies InlineConfig

export function entryBuildOptions(root: string, input: Record<string, string>, build: BuildOptions = {}, plugins: Plugin[] = []): InlineConfig {
  return {
    ...bundleOptions,
    root,
    plugins: [vue(), ...plugins],
    build: {
      manifest: true,
      cssCodeSplit: true,
      // Library mode leaves stylesheet lifetime to the entry loader.
      lib: { entry: input, formats: ['es'], fileName: (_format, name) => `${name}.js` },
      rolldownOptions: {
        external: id => Object.hasOwn(shared, id),
        output: { chunkFileNames: 'assets/[name]-[hash].js', assetFileNames: 'assets/[name]-[hash][extname]' },
      },
      ...build,
    },
  }
}

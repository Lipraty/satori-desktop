import { join, resolve } from 'node:path'
import { MakerZIP } from '@electron-forge/maker-zip'
import { PluginBase } from '@electron-forge/plugin-base'
import { VitePlugin } from '@electron-forge/plugin-vite'
import type { ForgeConfig } from '@electron-forge/shared-types'
import { buildBundle } from './build/bundle.mjs'

const bundle = join(import.meta.dirname, 'out/project-bundle')

class OfflineBundle extends PluginBase<undefined> {
  name = 'offline-project-bundle'
  override getHooks() {
    return {
      prePackage: async (_config: ForgeConfig, platform: string, arch: string) => {
        await buildBundle({ project: resolve(import.meta.dirname, '../boilerplate'), output: bundle, platform, arch })
      },
    }
  }
}

const config: ForgeConfig = {
  packagerConfig: { asar: true, prune: false, appBundleId: 'com.satori.app', extraResource: [bundle] },
  makers: [new MakerZIP({}, ['darwin', 'win32', 'linux'])],
  plugins: [new VitePlugin({
    build: [{ entry: 'src/main.mjs', config: 'vite.main.config.mts', target: 'main' }],
    renderer: [],
    hotRestart: true,
  }), new OfflineBundle(undefined)],
}

export default config

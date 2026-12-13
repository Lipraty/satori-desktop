import type {} from '@cordisjs/fs'
import type { SpecConfig } from '@cordisjs/spec'
import type {} from '@satoriapp/rpc'
import { Service, type Component, type Context } from 'cordis'
import type Schema from 'schemastery'
import type { ConfigTreeSnapshot } from '../shared/protocol.ts'
import { PluginImports } from './imports.ts'
import { projectConfig, type ConfigProjection } from './projection.ts'
import { ConfigInclude, initializeManifest } from './repository.ts'
import { installConfigRpc, type ConfigTransactions } from './rpc.ts'

export * from '../shared/protocol.ts'

export interface PluginMetadata {
  component?: Component
  label: string
  provides?: readonly string[]
  adapter?: boolean
  /** This package exports one-time initial members for a native Group. */
  group?: boolean
  /** Refine a recognized Schemastery schema for settings (for example, a secret role). */
  schema?: (schema: Schema) => Schema | undefined
}

export interface ConfigTreeOptions {
  path?: string
  initial: SpecConfig[]
  plugins?: Readonly<Record<string, PluginMetadata>>
  /** Workspace resolution fallback when the project has no local installation. */
  packageBase?: string
}

declare module 'cordis' {
  interface Events {
    'config/changed'(snapshot: ConfigTreeSnapshot): void
  }
  interface Context {
    configTree: ConfigTreeServer
  }
}

export class ConfigTreeServer extends Service {
  static inject = ['std:fs']
  private readonly options: ConfigTreeOptions
  private catalog!: ReadonlyMap<string, PluginMetadata>
  private api!: ConfigTransactions
  private tree!: ConfigInclude

  label(name: string) { return this.catalog.get(name)?.label }

  get transactions(): ConfigTransactions {
    return this.api
  }

  settle(): Promise<void> {
    return this.tree.settle()
  }

  constructor(ctx: Context, options: ConfigTreeOptions) {
    super(ctx, 'configTree')
    this.options = options
  }

  async [Service.init]() {
    const ctx = this.ctx
    const { path = 'satori.yml', initial, plugins, packageBase } = this.options
    const fs = ctx.std.fs
    const url = fs.resolve(path)
    const imports = new PluginImports(ctx, url, plugins, packageBase)
    await fs.mkdir(new URL('.', url), { recursive: true })
    await imports.prepare()
    this.catalog = imports.catalog
    await initializeManifest(fs, url, initial, imports)
    let projection: ConfigProjection | undefined
    const tree = await ctx.use(ConfigInclude, { path, imports, changed: () => projection?.changed() })
    if (!tree) throw new Error('Configuration was not mounted.')
    this.tree = tree
    await imports.prepareEntries(tree.entries)
    projection = projectConfig(ctx, tree, imports)
    this.api = installConfigRpc(ctx, tree, imports, projection)
    projection.changed()

    // Watch after seeding the file and coalesce notifications from atomic renames.
    let timer: NodeJS.Timeout | undefined
    fs.watch(tree.url).on('change', () => {
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        if (ctx.fiber.isRunning) void tree.refresh()
      }, 80)
    })
    ctx.effect(() => () => clearTimeout(timer))
  }
}

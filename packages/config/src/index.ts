import type {} from '@cordisjs/fs'
import { Spec, type SpecConfig } from '@cordisjs/spec'
import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui/server'
import { Service, type Component, type Context, type Fiber } from 'cordis'
import type Schema from 'schemastery'
import { PluginImports } from './imports.ts'
import { projectConfig, type ConfigProjection } from './projection.ts'
import { ConfigInclude, initializeManifest } from './repository.ts'
import { installAccountRpc, installConfigRpc } from './rpc.ts'
import { createTransactions, type ConfigTransactions } from './transactions.ts'
import { refinements } from './satori.ts'
import { createRemoteAccounts, type AdapterPermissions, type NetworkLoginQr } from './network/accounts.ts'
import { projectAdapterLogins } from './network/logins.ts'

export * from '../shared/protocol.ts'
export type { AdapterPermissions, NetworkLoginQr } from './network/accounts.ts'

export interface PluginMetadata {
  component?: Component
  label: string
  provides?: readonly string[]
  adapter?: boolean
  /** The package exports initial declarations for a native Group. */
  group?: boolean
  /** Refine a recognized Schemastery schema for settings (for example, a secret role). */
  schema?: (schema: Schema) => Schema | undefined
}

export interface ConfigTreeOptions {
  network?: boolean
  settings?: boolean
  path?: string
  initial?: SpecConfig[]
  plugins?: Readonly<Record<string, PluginMetadata>>
  /** Workspace resolution fallback when the project has no local installation. */
  packageBase?: string
}

declare module 'cordis' {
  interface Context {
    configTree: ConfigTreeServer
    network: true
    accountPermissions: AdapterPermissions
    networkAccounts: ReturnType<typeof createRemoteAccounts>
    networkLoginQr: NetworkLoginQr
  }
}

export default class ConfigTreeServer extends Service {
  static inject = ['std:fs']
  private readonly options: ConfigTreeOptions
  private tree!: ConfigInclude
  private readonly consumers: Fiber<void>[] = []
  transactions!: ConfigTransactions

  async settle() {
    // Services supplied by the tree itself can activate these injections after init.
    try { await this.tree.settle() }
    finally { await Promise.all(this.consumers) }
  }

  constructor(ctx: Context, options: ConfigTreeOptions = {}) {
    super(ctx, 'configTree')
    this.options = options
  }

  async [Service.init]() {
    const ctx = this.ctx
    const { path = 'satoriapp.yml', initial, plugins, packageBase, network = true, settings = true } = this.options
    const url = ctx.std.fs.resolve(path)
    const imports = new PluginImports(url, { ...plugins, ...refinements }, packageBase)
    if (initial) {
      await ctx.std.fs.mkdir(new URL('.', url), { recursive: true })
      await initializeManifest(ctx, url, initial)
    }
    let projection: ConfigProjection | undefined
    const host = ctx.extend({ [Spec.importKey]: imports.import.bind(imports) })
    const tree = await host.use(ConfigInclude, { path, watch: true, imports, changed: () => projection?.changed() })
    if (!tree) throw new Error('Configuration was not mounted.')
    this.tree = tree
    projection = projectConfig(tree, imports)
    const api = this.transactions = createTransactions(tree, imports, projection)
    let prepared: Promise<void> | undefined
    const prepare = () => prepared ??= imports.prepare().then(() => imports.prepareEntries(tree.entries))
    this.consumers.push(ctx.inject(['rpc'], async scope => {
      await prepare()
      installConfigRpc(scope, api)
      if (network) projectAdapterLogins(scope)
      projection.changed()
    }))
    if (network) {
      ctx.provide('network', true)
      ctx.inject(['rpc', 'networkAccounts'], installAccountRpc)
      this.consumers.push(ctx.inject(['accountPermissions'], async scope => {
        await prepare()
        scope.provide('networkAccounts', createRemoteAccounts(scope, scope.accountPermissions, api))
      }))
    }
    ctx.inject(['ui'], ({ ui }) => {
      if (network) ui.entry({
        name: 'network',
        dev: new URL('../ui/network/index.ts', import.meta.url),
        prod: new URL('../dist/network.js', import.meta.url),
      })
      if (settings) ui.entry({
        name: 'settings',
        dev: new URL('../ui/settings/index.ts', import.meta.url),
        prod: new URL('../dist/settings.js', import.meta.url),
      })
    })
    try {
      await this.settle()
    } catch (error) {
      // Individual Spec failures are editable through the surviving configuration host.
      if (!(error instanceof AggregateError)) throw error
      ctx.logger.warn('%d plugin declarations failed to start.', error.errors.length)
    }
  }
}

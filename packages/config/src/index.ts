import type {} from '@cordisjs/fs'
import type { SpecConfig } from '@cordisjs/spec'
import type {} from '@satoriapp/rpc'
import type {} from '@satoriapp/ui/server'
import { Service, type Context, type Fiber } from 'cordis'
import type Schema from 'schemastery'
import { PluginImports } from './imports.ts'
import { projectConfig, type ConfigProjection } from './projection.ts'
import { ConfigInclude } from './repository.ts'
import { installAccountRpc, installConfigRpc } from './rpc.ts'
import { createTransactions, type ConfigTransactions } from './transactions.ts'
import { refinements } from './satori.ts'
import { projectAdapterLogins } from './network/logins.ts'

export interface PluginMetadata {
  label: string
  provides?: readonly string[]
  adapter?: boolean
  /** Refine a recognized Schemastery schema for settings (for example, a secret role). */
  schema?: (schema: Schema) => Schema | undefined
}

export interface ConfigTreeOptions {
  network?: boolean
  settings?: boolean
  path?: string
  initial?: SpecConfig[]
  plugins?: Readonly<Record<string, PluginMetadata>>
  /** Directory or manifest URL for settings metadata in a development project. */
  packageBase?: string
}

declare module 'cordis' {
  interface Context {
    configTree: ConfigTreeServer
    network: true
    accountPermissions: AdapterPermissions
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
    if (initial) await ctx.std.fs.mkdir(new URL('.', url), { recursive: true })
    const imports = new PluginImports(url, { ...plugins, ...refinements }, packageBase)
    let projection: ConfigProjection | undefined
    const tree = await ctx.use(ConfigInclude, {
      path, initial, watch: true,
      changed: declarations => {
        if (!projection) return
        projection.changed()
        if (declarations) {
          void imports.prepareEntries(this.tree.declarations).then(() => projection?.changed(),
            () => ctx.logger.warn('Could not read plugin metadata.'))
        }
      },
    })
    if (!tree) throw new Error('Configuration was not mounted.')
    this.tree = tree
    await tree.read()
    await imports.prepareEntries(tree.declarations)
    projection = projectConfig(tree, imports)
    const api = this.transactions = createTransactions(tree, imports, projection)
    if (network) ctx.provide('network', true)
    this.consumers.push(ctx.inject(['rpc'], async scope => {
      await imports.prepare()
      installConfigRpc(scope, api)
      if (network) {
        projectAdapterLogins(scope)
        scope.inject(['accountPermissions'], permissions => installAccountRpc(permissions, api))
      }
      projection.changed()
    }))
    ctx.inject(['ui'], ({ ui }) => {
      for (const [name, enabled] of Object.entries({ network, settings })) {
        if (enabled) ui.entry({
          name,
          dev: new URL(`../ui/${name}/index.ts`, import.meta.url),
          prod: new URL(`../dist/${name}.js`, import.meta.url),
        })
      }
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

export interface NetworkLoginQr {
  read(id: string, sn: number): Promise<{ dataUrl: string }>
  refresh(id: string, sn: number): Promise<void>
}

type Scalar = string | number | boolean | null

interface AdapterPermission {
  name: string
  fields?: readonly string[]
  toggle?: boolean
  create?: Readonly<Record<string, Scalar>>
  remove?: boolean
  qr?: boolean
}

export type AdapterPermissions = Readonly<Record<string, AdapterPermission>>

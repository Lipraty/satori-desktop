import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { findPackageJSON } from 'node:module'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import type Include from '@cordisjs/include'
import { getImporter, setImporter, Spec, unwrapExports, type Importer, type SpecHost } from '@cordisjs/spec'
import type { Component, Context } from 'cordis'
import { resolve } from 'import-meta-resolve'
import type Schema from 'schemastery'
import { discover, isAdapter, packageRoot, readMetadata } from './catalog.ts'
import { groupName, nested, type ConfigDeclaration } from './groups.ts'
import type { PluginMetadata, ConfigTreeOptions } from './index.ts'

type ImportParent = [base: string, from?: string]
type ImportScope = (name: string, parent: ImportParent, attributes: ImportAttributes) => Promise<unknown>
type Bridge = { add(scope: ImportScope): string, remove(prefix: string): void }

const protocol = 'satori-import://'
const bridges = new WeakMap<Importer, Bridge>()

function createBridge(previous: Importer | undefined): Bridge {
  const scopes = new Map<string, ImportScope>()
  // Spec rc.0 exposes a process-wide importer; dispatch only the parents
  // belonging to these Include hosts, leaving other Cordis trees alone.
  const importer: Importer = (name, parent, attributes) => {
    if (parent?.startsWith(protocol)) {
      const end = parent.indexOf('/', protocol.length)
      const scope = scopes.get(parent.slice(0, end + 1))
      if (scope) {
        const anchor = JSON.parse(Buffer.from(parent.slice(end + 1, -1), 'base64url').toString()) as ImportParent
        return scope(name, anchor, attributes)
      }
    }
    if (previous) return previous(name, parent, attributes)
    const specifier = parent && name.startsWith('.') ? new URL(name, parent).href : name
    return import(/* @vite-ignore */ specifier, { with: attributes })
  }
  const bridge: Bridge = {
    add(scope) {
      const prefix = `${protocol}${randomUUID()}/`
      scopes.set(prefix, scope)
      return prefix
    },
    remove(prefix) {
      scopes.delete(prefix)
      if (!scopes.size && getImporter() === importer) setImporter(previous)
    },
  }
  bridges.set(importer, bridge)
  setImporter(importer)
  return bridge
}

const notFound = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND'

function key(name: string, from?: string) { return from ? `${from}\0${name}` : name }

export class PluginImports {
  readonly catalog: Map<string, PluginMetadata>
  readonly components = new Map<string, Component>()
  private readonly scopedComponents = new Map<string, Component>()
  private readonly scopedMetadata = new Map<string, PluginMetadata>()
  private readonly descriptions = new Map<string, Promise<PluginMetadata | undefined>>()
  private readonly base: string
  private readonly prefix: string
  private readonly nested = new WeakMap<typeof Include, typeof Include>()
  private readonly refined = new Map<string, WeakMap<Schema, Schema | undefined>>()

  private readonly plugins: ConfigTreeOptions['plugins']
  private readonly packageBase?: string

  constructor(ctx: Context, url: URL, plugins: ConfigTreeOptions['plugins'], packageBase?: string) {
    this.base = new URL('.', url).href
    this.plugins = plugins
    this.packageBase = packageBase
    this.catalog = new Map<string, PluginMetadata>([
      [groupName, { label: 'Group', group: true }],
      ['@cordisjs/include', { label: 'Include' }],
      ...Object.entries(plugins ?? {}),
    ])
    const current = getImporter()
    const bridge = (current && bridges.get(current)) || createBridge(current)
    this.prefix = bridge.add((name, parent, attributes) => this.import(name, parent, attributes))
    ctx.effect(() => () => bridge.remove(this.prefix))
  }

  async prepare() {
    for (const [name, metadata] of await discover(new URL(this.base))) {
      const item = { ...metadata, ...this.catalog.get(name) }
      this.catalog.set(name, item)
      this.descriptions.set(name, Promise.resolve(item))
    }
    if (this.packageBase && new URL('.', this.packageBase).href !== this.base) {
      // Dev Homes share the project's dependencies, which Yarn may hoist.
      const manifest = new URL('package.json', this.packageBase)
      const { dependencies } = JSON.parse(await readFile(manifest, 'utf8'))
      await Promise.all(Object.keys(dependencies ?? {}).map(name => this.describe(name)))
    }
  }

  async prepareEntries(entries: readonly ConfigDeclaration[]) {
    await Promise.all(entries.map(async entry => {
      const children = nested(entry)
      if (children) {
        if (entry.package) await this.describe(entry.package)
        return this.prepareEntries(children)
      }
      const metadata = await this.describe(entry.name, entry.from)
      // Editors need the schema even after a disabled instance is restarted.
      // Never evaluate unrelated packages merely because they are installed.
      if (isAdapter(entry.name) || metadata?.adapter || metadata?.schema || (entry.disabled === true && (entry.config || metadata))) {
        await this.load(entry.name, entry.from).catch(() => {})
      }
    }))
  }

  metadata(name: string, from?: string) {
    return (from && this.scopedMetadata.get(key(name, from))) || this.catalog.get(name)
  }

  component(name: string, from?: string) {
    return this.plugins?.[name]?.component ?? (from ? this.scopedComponents : this.components).get(key(name, from))
  }

  describe(name: string, from?: string): Promise<PluginMetadata | undefined> {
    const id = key(name, from)
    let task = this.descriptions.get(id)
    if (!task) {
      task = this.readDescription(name, from)
      this.descriptions.set(id, task)
      // A missing package can be installed later without restarting the host.
      void task.then(metadata => {
        if (!metadata) this.descriptions.delete(id)
      }, () => this.descriptions.delete(id))
    }
    return task
  }

  private async readDescription(name: string, from?: string) {
    const supplied = from ? this.plugins?.[name] : this.catalog.get(name)
    if (!packageRoot.test(name) || name === groupName || name === '@cordisjs/include') return supplied
    let path: string | undefined
    let parents: Iterable<string>
    try {
      parents = this.parents(this.base, from)
    } catch (error) {
      if (from && notFound(error)) return supplied
      throw error
    }
    for (const parent of parents) {
      if (!parent.startsWith('file:')) continue
      try {
        path = findPackageJSON(name, parent)
        if (path) break
      } catch (error) {
        if (!notFound(error)) throw error
      }
    }
    const resolved = path && await readMetadata(path, name)
    const metadata = resolved ? { ...resolved, ...supplied } : supplied
    if (metadata) (from ? this.scopedMetadata : this.catalog).set(key(name, from), metadata)
    return metadata
  }

  private parents(base: string, from?: string) {
    if (from) return [this.resolve(from, this.base)]
    return new Set([base, this.base, ...(this.packageBase ? [this.packageBase] : [])])
  }

  private resolve(name: string, base: string, from?: string): string {
    if (name === groupName || name === '@cordisjs/include') return import.meta.resolve(name)
    const parents = this.parents(base, from)
    if (isAbsolute(name)) return pathToFileURL(name).href
    if (name.startsWith('.') || URL.canParse(name)) return resolve(name, parents.values().next().value!)
    let missing: unknown
    for (const parent of parents) {
      try {
        return resolve(name, parent)
      } catch (error) {
        if (!notFound(error)) throw error
        missing = error
      }
    }
    throw missing
  }

  async groupInitial(name: string): Promise<ConfigDeclaration[]> {
    const url = this.resolve(name, this.base)
    const { initial } = await import(/* @vite-ignore */ url)
    if (!Array.isArray(initial)) throw new Error('The package does not export initial group members.')
    return initial
  }

  private async import(name: string, [base, from]: ImportParent, attributes: ImportAttributes) {
    const supplied = this.plugins?.[name]?.component
    if (supplied) return { default: supplied }
    const url = this.resolve(name, base, from)
    const exports = await import(/* @vite-ignore */ url, { with: attributes })
    const component = unwrapExports(exports) as Component
    if ((from || base === this.base) && (typeof component === 'function' || typeof component?.apply === 'function')) {
      (from ? this.scopedComponents : this.components).set(key(name, from), component)
    }
    if (name === '@cordisjs/include' && typeof component === 'function') {
      const IncludeComponent = component as typeof Include
      let NestedInclude = this.nested.get(IncludeComponent)
      if (!NestedInclude) {
        const scope = this
        NestedInclude = class extends IncludeComponent {
          constructor(ctx: Context, config: Include.Config) {
            super(ctx, config)
            scope.bind(ctx, this)
          }
        }
        this.nested.set(IncludeComponent, NestedInclude)
      }
      return { default: NestedInclude }
    }
    return exports
  }

  async load(name: string, from?: string): Promise<Component> {
    const cached = this.component(name, from)
    if (cached) return cached
    const component = unwrapExports(await this.import(name, [this.base, from], {})) as Component
    if (typeof component === 'function' || typeof component?.apply === 'function') return component
    throw new TypeError('Module does not export a Cordis component.')
  }

  schema(name: string, config: unknown, from?: string): Schema | undefined {
    if (typeof config !== 'function' || !('toJSON' in config) || !('meta' in config)) return
    const schema = config as Schema
    if (schema['~standard']?.vendor !== 'schemastery') return
    const refine = this.metadata(name, from)?.schema
    if (!refine) return schema
    let cached = this.refined.get(name)
    if (!cached) this.refined.set(name, cached = new WeakMap())
    if (!cached.has(schema)) cached.set(schema, refine(schema))
    return cached.get(schema)
  }

  bind(ctx: Context, include: Include) {
    const base = new URL('.', include.url).href
    const context = (from?: string) => {
      const parent = Buffer.from(JSON.stringify([base, from])).toString('base64url')
      return include.ctx.intercept('std:fs', { baseUrl: `${this.prefix}${parent}/` })
    }
    // Only the SpecHost view uses the import parent. Plugins and Include still
    // resolve filesystem paths against the real manifest directory.
    const host: SpecHost = {
      ctx: context(),
      attach: include.attach.bind(include),
      commit: include.commit.bind(include),
      detach: include.detach.bind(include),
      locate: include.locate.bind(include),
      report: include.report.bind(include),
      settle: include.settle.bind(include),
    }
    ctx[Spec.hostKey] = host
    const origins = new Map<string, SpecHost>()
    const hosted = new Set([host])
    const spec = ctx.registry.resolve(Spec)
    ctx.on('internal/fiber', fiber => {
      if (fiber.uid === null || fiber.runtime?.callback !== spec || !hosted.has(fiber.ctx[Spec.hostKey]!)) return
      // Group uses native Specs. Set the import parent on each Spec's own
      // context before its constructor captures it; children without `from`
      // use the project even when their parent was seeded by a package.
      const from = (fiber.config as ConfigDeclaration).from
      if (!from) {
        fiber.ctx[Spec.hostKey] = host
        return
      }
      let origin = origins.get(from)
      if (!origin) {
        origin = { ...host, ctx: context(from) }
        origins.set(from, origin)
        hosted.add(origin)
      }
      fiber.ctx[Spec.hostKey] = origin
    }, { global: true })
    ctx.effect(() => () => {
      if (ctx[Spec.hostKey] === host) delete ctx[Spec.hostKey]
    })
  }
}

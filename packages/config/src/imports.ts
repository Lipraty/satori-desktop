import { readFile } from 'node:fs/promises'
import { findPackageJSON } from 'node:module'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { unwrapExports } from '@cordisjs/spec'
import type { Component } from 'cordis'
import { resolve } from 'import-meta-resolve'
import type Schema from 'schemastery'
import { discover, isAdapter, packageRoot, readMetadata } from './catalog.ts'
import { groupName, nested, type ConfigDeclaration } from './groups.ts'
import type { PluginMetadata, ConfigTreeOptions } from './index.ts'

const notFound = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND'

function key(name: string, from?: string) { return from ? `${from}\0${name}` : name }

export class PluginImports {
  readonly catalog: Map<string, PluginMetadata>
  private readonly components = new Map<string, Component>()
  private readonly scopedMetadata = new Map<string, PluginMetadata>()
  private readonly base: string
  private readonly refined = new Map<string, WeakMap<Schema, Schema | undefined>>()

  private readonly plugins: ConfigTreeOptions['plugins']
  private readonly packageBase?: string

  constructor(url: URL, plugins: ConfigTreeOptions['plugins'], packageBase?: string) {
    this.base = new URL('.', url).href
    this.plugins = plugins
    this.packageBase = packageBase
    this.catalog = new Map<string, PluginMetadata>([
      [groupName, { label: 'Group', group: true }],
      ['@cordisjs/include', { label: 'Include' }],
      ...Object.entries(plugins ?? {}),
    ])
  }

  async prepare() {
    for (const [name, metadata] of await discover(new URL(this.base))) {
      this.catalog.set(name, { ...metadata, ...this.catalog.get(name) })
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
    return this.plugins?.[name]?.component ?? this.components.get(key(name, from))
  }

  async describe(name: string, from?: string) {
    const cache = from ? this.scopedMetadata : this.catalog
    const id = key(name, from)
    const supplied = cache.get(id) ?? this.plugins?.[name]
    if (supplied || !packageRoot.test(name)) return supplied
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
    const metadata = path ? await readMetadata(path, name) : undefined
    if (metadata) cache.set(id, metadata)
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
    // Resolve the group selected by this project's manifest, not the host's dependencies.
    const { initial } = await import(/* @vite-ignore */ url)
    if (!Array.isArray(initial)) throw new Error('The package does not export initial group members.')
    return initial
  }

  async import({ name, from }: ConfigDeclaration, base = this.base) {
    const supplied = this.plugins?.[name]?.component
    if (supplied) return { default: supplied }
    const url = this.resolve(name, base, from)
    const exports = await import(/* @vite-ignore */ url)
    const component = unwrapExports(exports) as Component
    if ((from || base === this.base) && (typeof component === 'function' || typeof component?.apply === 'function')) {
      this.components.set(key(name, from), component)
    }
    return exports
  }

  async load(name: string, from?: string): Promise<Component> {
    const cached = this.component(name, from)
    if (cached) return cached
    const component = unwrapExports(await this.import({ name, from })) as Component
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
}

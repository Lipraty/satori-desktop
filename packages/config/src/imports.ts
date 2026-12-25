import { readFile, readdir } from 'node:fs/promises'
import { findPackageJSON } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unwrapExports, type SpecConfig } from '@cordisjs/spec'
import type { Component } from 'cordis'
import { resolve } from 'import-meta-resolve'
import type Schema from 'schemastery'
import { groupName, nested } from './groups.ts'
import type { PluginMetadata } from './index.ts'

export class PluginImports {
  readonly catalog: Map<string, PluginMetadata>
  private readonly components = new Map<string, Component>()
  private readonly refined = new Map<string, WeakMap<Schema, Schema | undefined>>()
  private readonly roots: string[]

  constructor(url: URL, plugins: Readonly<Record<string, PluginMetadata>>, packageBase?: string) {
    this.roots = [new URL('.', url).href]
    if (packageBase) this.roots.push(packageBase)
    this.catalog = new Map([
      [groupName, { label: 'Group' }],
      ['@cordisjs/include', { label: 'Include' }],
      ...Object.entries(plugins),
    ])
  }

  async prepare() {
    for (const root of this.roots) {
      const base = new URL('.', root)
      if (base.protocol !== 'file:') continue
      const modules = fileURLToPath(new URL('node_modules/', base))
      const names: string[] = []
      for (const name of await folders(modules)) {
        if (name.startsWith('@')) {
          for (const child of await folders(join(modules, name))) names.push(name + '/' + child)
        } else names.push(name)
      }
      await Promise.all(names.map(name => this.describe(name)))
      // Direct dependencies may be hoisted above the manifest's directory.
      try {
        const { dependencies } = JSON.parse(await readFile(new URL('package.json', base), 'utf8'))
        await Promise.all(Object.keys(dependencies ?? {}).map(name => this.describe(name)))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }

  async prepareEntries(entries: readonly SpecConfig[]) {
    await Promise.all(entries.map(async entry => {
      const children = nested(entry)
      if (children) return this.prepareEntries(children)
      await this.describe(entry.name)
      // An explicitly declared disabled plugin still needs its form schema.
      // This does not apply the plugin or evaluate undeclared catalog packages.
      await this.load(entry.name).catch(() => {})
    }))
  }

  metadata(name: string) { return this.catalog.get(name) }
  component(name: string) { return this.components.get(name) }

  async describe(name: string) {
    const supplied = this.catalog.get(name)
    if (supplied || !packageRoot.test(name)) return supplied
    for (const parent of this.roots) {
      if (!parent.startsWith('file:')) continue
      try {
        const path = findPackageJSON(name, parent)
        if (!path) continue
        const metadata = await readMetadata(path, name)
        if (metadata) this.catalog.set(name, metadata)
        return metadata
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') throw error
      }
    }
  }

  // Only settings/schema lookup uses this resolver. Native Include/Spec alone
  // determines where and how the declared component is actually loaded.
  async load(name: string): Promise<Component> {
    const cached = this.component(name)
    if (cached) return cached
    for (const root of this.roots) {
      let url: string
      try { url = resolve(name, root) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') throw error
        if (name.startsWith('.')) throw error
        continue
      }
      const component = unwrapExports(await import(/* @vite-ignore */ url)) as Component
      if (typeof component !== 'function' && typeof component?.apply !== 'function') throw new TypeError('Module does not export a Cordis component.')
      this.components.set(name, component)
      return component
    }
    throw new Error('Plugin module was not found.')
  }

  schema(name: string, config: unknown): Schema | undefined {
    if (typeof config !== 'function' || !('toJSON' in config) || !('meta' in config)) return
    const schema = config as Schema
    if (schema['~standard']?.vendor !== 'schemastery') return
    const refine = this.metadata(name)?.schema
    if (!refine) return schema
    let cached = this.refined.get(name)
    if (!cached) this.refined.set(name, cached = new WeakMap())
    if (!cached.has(schema)) cached.set(schema, refine(schema))
    return cached.get(schema)
  }
}

// Satori core advertises these package patterns. Subpath exports such as
// adapter-foo/login are separate components, not additional adapters.
export function isAdapter(name: string) {
  return /^(?:@[^/]+\/adapter-|satori-adapter-|@[^/]+\/satori-adapter-)[^/]+$/.test(name)
}

const packageRoot = /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/

async function readMetadata(path: string, name: string): Promise<PluginMetadata | undefined> {
  let metadata
  try {
    metadata = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  const adapter = typeof metadata?.cordis?.adapter === 'boolean' ? metadata.cordis.adapter : isAdapter(name)
  if (!adapter && !metadata?.cordis && !/^(?:@[^/]+\/)?(?:cordis|satori)-plugin-/.test(name)) return
  const provides = metadata?.cordis?.service?.implements
  return {
    label: typeof metadata?.displayName === 'string' ? metadata.displayName : name,
    adapter,
    provides: Array.isArray(provides) ? provides.filter(item => typeof item === 'string') : undefined,
  }
}

async function folders(path: string) {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
      .map(entry => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

import type {} from '@satoriapp/rpc'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Service, type Context } from 'cordis'
import { encodeUiAssetPath, readUiEntryAssets, uiAssetContentType, type UiEntryAssets } from './entry-assets.ts'
import { decodeUiAssetPath, type UiPluginEntry, type UiPluginSnapshot } from '../shared/protocol.ts'

export * from '../shared/protocol.ts'

export const webRoot = fileURLToPath(new URL('../dist/web/', import.meta.url))

export interface UiEntryRegistration {
  name: string
  dev: URL
  prod: URL
}

export interface UiConfig {
  /** Compile and watch explicitly declared development sources instead of serving built artifacts. */
  dev?: boolean
}

interface EntryDeclaration {
  id: string
  name: string
}

interface EntrySource {
  declarations: Set<EntryDeclaration>
  output?: UiEntryAssets
  assets?: Pick<UiPluginEntry, 'src' | 'css'>
  close?: () => Promise<void>
}

interface UiState {
  revision: number
  entries: Map<EntryDeclaration, EntrySource>
  sources: Map<string, EntrySource>
  assets: Map<string, { files: UiEntryAssets['files']; sources: number }>
}

declare module 'cordis' {
  interface Context {
    ui: UI
  }
}

export class UI extends Service {
  static inject = ['rpc']

  private readonly dev: boolean
  // Cordis binds service methods to the calling context. Keep mutable state on a shared object.
  private readonly state: UiState = { revision: 0, entries: new Map(), sources: new Map(), assets: new Map() }
  private readonly publish: () => void

  constructor(ctx: Context, { dev = false }: UiConfig = {}) {
    super(ctx, 'ui')
    this.dev = dev
    const rpc = ctx.rpc
    rpc.handle('ui.entry.list', this.snapshot)
    this.publish = () => {
      this.state.revision++
      rpc.emit('ui-entries-updated', this.snapshot())
    }
  }

  private readonly snapshot = (): UiPluginSnapshot => ({
    revision: this.state.revision,
    entries: Array.from(this.state.entries, ([entry, source]) => ({ ...entry, ...source.assets })),
  })

  private updateSource(source: EntrySource, output?: UiEntryAssets) {
    const previous = source.output
    if (previous?.version === output?.version) return
    const { assets } = this.state
    if (previous) {
      const asset = assets.get(previous.version)!
      if (!--asset.sources) assets.delete(previous.version)
    }
    source.output = output
    if (!output) {
      source.assets = undefined
      return
    }
    const asset = assets.get(output.version)
    if (asset) asset.sources++
    else assets.set(output.version, { files: output.files, sources: 1 })
    const root = `/entries/${output.version}/`
    source.assets = {
      src: root + encodeUiAssetPath(output.entry),
      ...(output.css.length ? { css: output.css.map(file => root + encodeUiAssetPath(file)) } : {}),
    }
  }

  entry({ name, dev, prod }: UiEntryRegistration): () => void {
    const { state, publish } = this
    const url = this.dev ? dev : prod
    const href = url.href
    const logger = this.ctx.logger
    const report = (error: unknown) => logger.error('Failed to prepare UI entry %s: %o', name, error)
    let changed = false
    const dispose = this.ctx.effect(() => {
      let source = state.sources.get(href)
      if (!source) {
        const created: EntrySource = { declarations: new Set() }
        source = created
        state.sources.set(href, source)
        if (this.dev) {
          const abort = new AbortController()
          const watching = import('../build/dev.ts').then(({ watchUiEntry }) => watchUiEntry(url, abort.signal, (output) => {
            if (abort.signal.aborted || created.output?.version === output.version) return
            this.updateSource(created, output)
            publish()
          })).catch((error) => { if (!abort.signal.aborted) report(error) })
          created.close = () => {
            abort.abort()
            return watching
          }
        } else {
          try { this.updateSource(created, readUiEntryAssets(url)) } catch (error) { report(error) }
        }
      }
      const owned = source
      const entry = { id: randomUUID(), name }
      source.declarations.add(entry)
      state.entries.set(entry, source)
      changed = true
      return () => {
        state.entries.delete(entry)
        owned.declarations.delete(entry)
        if (owned.declarations.size) {
          publish()
          return
        }
        state.sources.delete(href)
        this.updateSource(owned)
        publish()
        return owned.close?.()
      }
    })
    if (changed) publish()
    return dispose
  }

  async asset(pathname: string): Promise<Response | undefined> {
    const path = decodeUiAssetPath(pathname, '/entries/')
    if (!path) return
    const slash = path.indexOf('/')
    if (slash < 0) return
    const file = path.slice(slash + 1)
    const body = this.state.assets.get(path.slice(0, slash))?.files.get(file)
    if (!body) return
    return new Response(body, {
      headers: {
        'Content-Type': uiAssetContentType(file),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Cache-Control': 'no-cache',
      },
    })
  }
}

export default UI

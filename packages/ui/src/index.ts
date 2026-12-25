import { stream } from '@satoriapp/rpc'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Service, type Context } from 'cordis'
import { encodeUiAssetPath, readUiEntryAssets, uiAssetContentType, type UiEntryAssets } from './entry-assets.ts'
import { decodeUiAssetPath, type UiPluginEntry, type UiPluginSnapshot } from '../shared/protocol.ts'
import { mountElectron } from './electron/index.ts'
import { mountHttp, type HttpOptions } from './http/index.ts'

export * from '../shared/protocol.ts'

export const webRoot = fileURLToPath(new URL('../dist/web/', import.meta.url))

export interface UiEntryRegistration {
  name: string
  dev: URL
  prod: URL
}

export interface UiConfig extends HttpOptions {
  /** Disable WebUI delivery when sharing a listener with other services. */
  http?: boolean
  /** Compile and watch explicitly declared development sources instead of serving built artifacts. */
  dev?: boolean
}

interface EntryDeclaration {
  id: string
  name: string
}

interface EntrySource {
  users: number
  output?: UiEntryAssets
  assets?: Pick<UiPluginEntry, 'src' | 'css'>
  close?: () => Promise<void>
}

interface UiState {
  entries: Map<EntryDeclaration, EntrySource>
  sources: Map<string, EntrySource>
  assets: Map<string, { files: UiEntryAssets['files']; sources: number }>
  watchers: Set<{ crossOrigin: boolean; publish: (snapshot: UiPluginSnapshot) => void }>
}

declare module 'cordis' {
  interface Context {
    ui: UI
  }
}

export class UI extends Service {
  static inject = ['rpc']

  private readonly config: UiConfig
  // Cordis binds service methods to the calling context. Keep mutable state on a shared object.
  private readonly state: UiState = { entries: new Map(), sources: new Map(), assets: new Map(), watchers: new Set() }

  constructor(ctx: Context, config: UiConfig = {}) {
    super(ctx, 'ui')
    this.config = { dev: process.defaultApp, ...config }
    const ui = this
    ctx.rpc.handle('ui.entry.list', function (params) {
      return params?.watch ? ui.watch(this.signal, this.peer.crossOrigin) : ui.snapshot(this.peer.crossOrigin)
    })
  }

  async [Service.init]() {
    if (process.versions.electron) {
      await this.ctx.inject([
        'rpc', 'rpcIpc', 'electron:app', 'electron:windows', 'electron:ipc',
        'electron:dialog', 'electron:protocol', 'electron:shell',
      ], scope => mountElectron(scope, this, this.config.dev))
    } else if (this.config.http !== false) {
      await this.ctx.inject(['std:server', 'rpc'], scope => mountHttp(scope, this, this.config))
    }
  }

  private readonly snapshot = (crossOrigin = false): UiPluginSnapshot => ({
    entries: Array.from(this.state.entries, ([entry, source]) =>
      crossOrigin ? { ...entry } : { ...entry, ...source.assets }),
  })

  private readonly publish = () => {
    let local: UiPluginSnapshot | undefined
    let remote: UiPluginSnapshot | undefined
    for (const { crossOrigin, publish } of this.state.watchers)
      publish(crossOrigin ? (remote ??= this.snapshot(true)) : (local ??= this.snapshot()))
  }

  private async *watch(signal: AbortSignal, crossOrigin: boolean): AsyncGenerator<UiPluginSnapshot, UiPluginSnapshot> {
    yield* stream<UiPluginSnapshot>(signal, publish => {
      const watcher = { crossOrigin, publish }
      this.state.watchers.add(watcher)
      publish(this.snapshot(crossOrigin))
      return () => { this.state.watchers.delete(watcher) }
    })
    return this.snapshot(crossOrigin)
  }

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
    const url = this.config.dev ? dev : prod
    const href = url.href
    const logger = this.ctx.logger
    const report = (error: unknown) => logger.error('Failed to prepare UI entry %s: %o', name, error)
    const dispose = this.ctx.effect(() => {
      let source = state.sources.get(href)
      if (!source) {
        const created: EntrySource = { users: 0 }
        source = created
        state.sources.set(href, source)
        if (this.config.dev) {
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
      source.users++
      state.entries.set(entry, source)
      return () => {
        state.entries.delete(entry)
        if (--owned.users) {
          publish()
          return
        }
        state.sources.delete(href)
        this.updateSource(owned)
        publish()
        return owned.close?.()
      }
    })
    publish()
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

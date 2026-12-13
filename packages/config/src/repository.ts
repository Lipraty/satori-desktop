import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import Fs, { FsError } from '@cordisjs/fs'
import MemoryFs from '@cordisjs/fs-memory'
import Group from '@cordisjs/group'
import Include from '@cordisjs/include'
import type { Spec, SpecConfig } from '@cordisjs/spec'
import { Context, type Fiber } from 'cordis'
import type { ConfigMutationResult } from '../shared/protocol.ts'
import { initializeGroups, type ConfigDeclaration } from './groups.ts'
import type { PluginImports } from './imports.ts'

export class ConfigInclude extends Include {
  private root?: Fiber
  private deferredCommits?: Map<Spec, Partial<SpecConfig>>
  private deferredRefresh = false
  private rejectedWrite?: Uint8Array
  readonly components = new WeakMap<Spec, Fiber>()

  private readonly options: Include.Config & { imports: PluginImports, changed: () => void }

  constructor(ctx: Context, options: Include.Config & { imports: PluginImports, changed: () => void }) {
    super(ctx, options)
    this.options = options
    options.imports.bind(ctx, this)
    const group = ctx.registry.resolve(Group)
    const self = this
    ctx.on('internal/fiber', fiber => {
      if (fiber.parent.fiber === ctx.fiber && fiber.runtime?.callback === group) this.root = fiber
    }, { global: true })
    ctx.on('internal/update', function (_config, next) {
      if (this === self.root) options.changed()
      return next()
    }, { global: true, prepend: true })
  }

  get entries(): readonly ConfigDeclaration[] {
    return this.root?.config ?? []
  }

  async refresh() {
    if (!this.ctx.fiber.isRunning) return
    try {
      // If the rollback could not reach disk, ignore notifications for our
      // failed write, but continue to accept external replacements.
      const rejected = this.rejectedWrite
      if (rejected && Buffer.compare(await this.ctx.std.fs.file(this.url).bytes(), rejected) === 0) return
      if (this.deferredCommits) {
        this.deferredRefresh = true
        return
      }
      if (!this.ctx.fiber.isRunning || this.rejectedWrite !== rejected) return
      this.rejectedWrite = undefined
      // A hand-written addition follows the same one-time initialization as
      // an entry added through Settings, before any new child is activated.
      await initializeManifest(this.ctx.std.fs, this.url, undefined, this.options.imports)
      if (this.deferredCommits) {
        this.deferredRefresh = true
        return
      }
      if (this.ctx.fiber.isRunning) await this.readManifest()
    } catch {
      this.ctx.logger.error('Could not refresh plugin configuration.')
    }
  }

  private async readManifest() {
    this.deferredRefresh = false
    await super.refresh()
    await this.root
    await this.options.imports.prepareEntries(this.entries)
    this.options.changed()
  }

  commit(spec: Spec, patch: Partial<SpecConfig>) {
    if (!this.ctx.fiber.isRunning) return
    if (this.deferredCommits) {
      this.deferredCommits.set(spec, { ...this.deferredCommits.get(spec), ...patch })
    } else if (!this.rejectedWrite) {
      super.commit(spec, patch)
    }
  }

  async save(fs: Fs, edit: EditManifest): Promise<EditFailure | { id?: string, saved: boolean }> {
    // Keep the live Include's self-writes and watcher from racing the writer.
    const commits = this.deferredCommits = new Map<Spec, Partial<SpecConfig>>()
    let replay = true
    try {
      await this.flush()
      const result = await writeManifest(fs, this.url, edit)
      if ('ok' in result || !result.saved) return result
      try {
        if (this.ctx.fiber.isRunning) {
          await this.readManifest()
          if (this.ctx.fiber.isRunning && result.matches(this.entries)) {
            this.rejectedWrite = undefined
            return { id: result.id, saved: true }
          }
        }
      } catch {
        // A rejected refresh needs the same recovery as an unmatched tree.
      }
      replay = false
      return result.commit ? await this.recover(fs, result.commit) : saveFailure('Could not reload plugin configuration.')
    } finally {
      this.deferredCommits = undefined
      if (replay) for (const [spec, patch] of commits) this.commit(spec, patch)
      if (this.deferredRefresh) await this.refresh()
    }
  }

  private async recover(fs: Fs, commit: ManifestCommit) {
    let external: Uint8Array | undefined
    try {
      external = await replaceManifest(fs, this.url, commit.written, commit.original)
    } catch {
      this.rejectedWrite = commit.written
      return saveFailure('Could not reload plugin configuration or restore the previous manifest.')
    }
    const restored = external === undefined
    if (!this.rejectedWrite || Buffer.compare(external ?? commit.original, this.rejectedWrite) !== 0) {
      this.rejectedWrite = undefined
      try {
        if (this.ctx.fiber.isRunning) await this.readManifest()
        if (!this.ctx.fiber.isRunning || !restored || isDeepStrictEqual(this.entries, commit.entries)) {
          return saveFailure(restored
            ? 'Could not reload plugin configuration. The previous manifest was restored.'
            : 'Could not reload plugin configuration. External changes were kept.')
        }
      } catch {
        // The file is safe, but the live tree could not be reconciled.
      }
    }
    return saveFailure(restored
      ? 'Restored the previous manifest but could not recover the live plugin configuration.'
      : 'Kept external changes but could not recover the live plugin configuration.')
  }

  report(type: 'apply' | 'reload' | 'unload', fiber: Fiber, spec: Spec) {
    super.report(type, fiber, spec)
    if (type !== 'unload') this.components.set(spec, fiber)
    else if (this.components.get(spec) === fiber) this.components.delete(spec)
  }
}

class ManifestWriter extends Include {
  finish() { return this.flush() }
}

type Edit = {
  id: string
  matches: (entries: readonly ConfigDeclaration[]) => boolean
  unchanged?: boolean
}
type EditFailure = Extract<ConfigMutationResult, { ok: false }>

export type EditManifest = (writer: Include, entries: readonly ConfigDeclaration[]) => Promise<Edit | EditFailure>

type ManifestCommit = {
  original: Uint8Array<ArrayBuffer>
  written: Uint8Array
  entries: readonly SpecConfig[]
}

function saveFailure(message: string): EditFailure {
  return { ok: false, error: { kind: 'save', message } }
}

async function replaceManifest(fs: Fs, url: URL, expected: Uint8Array | undefined, contents: Uint8Array<ArrayBuffer>) {
  const temp = new URL(`.satori-config-${randomUUID()}.tmp`, url)
  await fs.file(temp).write(contents, { mode: 0o600, exclusive: true })
  let renamed = false
  try {
    // Do not overwrite a newer external edit while rolling ours back.
    const current = await fs.file(url).bytes().catch(error => {
      if (expected === undefined && error instanceof FsError && error.code === 'NotFound') return
      throw error
    })
    if (current && (!expected || Buffer.compare(current, expected) !== 0)) return current
    await fs.rename(temp, url)
    renamed = true
  } finally {
    if (!renamed) await fs.remove(temp, { force: true })
  }
}

async function withWriter<T>(
  url: URL, options: { original?: Uint8Array<ArrayBuffer>, initial?: ConfigDeclaration[] },
  run: (writer: ManifestWriter, entries: ConfigDeclaration[], read: () => Promise<Uint8Array<ArrayBuffer>>) => Promise<T>,
) {
  // Reuse Include's own YAML, grouping and edit semantics without activating a
  // speculative plugin tree. A dispose-time retry can only touch memory.
  const ctx = new Context()
  let group: Fiber | undefined
  ctx.registry.replace(Group, { Config: Group.Config, apply(scope) { group = scope.fiber } })
  try {
    const path = new URL(url.pathname.split('/').at(-1)!, 'memory:///')
    const memory = await ctx.use(Fs)
    await ctx.use(MemoryFs, options.original ? { files: { [path.href]: options.original } } : {})
    const writer = await ctx.use(ManifestWriter, { path: path.href, initial: options.initial })
    if (!writer || !memory) throw new Error('Could not mount the configuration writer.')
    await group
    const entries: ConfigDeclaration[] = group?.config ?? []
    return await run(writer, entries, () => memory.file(path).bytes())
  } finally {
    await ctx.fiber.dispose()
  }
}

export async function initializeManifest(fs: Fs, url: URL, initial: ConfigDeclaration[] | undefined, imports: PluginImports) {
  const file = fs.file(url)
  const original = await file.bytes().catch(error => {
    if (error instanceof FsError && error.code === 'NotFound') return
    throw error
  })
  if (!original) {
    if (!initial) return
    const declarations = await initializeGroups(initial, imports)
    await withWriter(url, { initial: declarations }, async (_writer, _entries, read) => {
      if (await replaceManifest(fs, url, undefined, await read())) {
        throw new Error('Plugin configuration was created concurrently.')
      }
    })
    return
  }
  await withWriter(url, { original }, async (writer, entries, read) => {
    const expanded = await initializeGroups(entries, imports)
    if (expanded === entries) return
    for (const [index, entry] of expanded.entries()) {
      if (entry === entries[index]) continue
      const { id, ...patch } = entry
      writer.update(id!, patch)
    }
    await writer.finish()
    const written = await read()
    if (Buffer.compare(original, written) === 0 || await replaceManifest(fs, url, original, written)) {
      throw new Error('Could not save the initial package groups.')
    }
  })
}

async function writeManifest(
  fs: Fs, url: URL, edit: EditManifest,
): Promise<EditFailure | { id?: string, saved: false } | { id: string, saved: true, matches: Edit['matches'], commit?: ManifestCommit }> {
  const original = await fs.file(url).bytes().catch(() => undefined)
  if (!original) return { saved: false }
  return withWriter(url, { original }, async (writer, entries, read) => {
    const result = await edit(writer, entries)
    if ('ok' in result) return result
    if (result.unchanged) return { id: result.id, saved: true, matches: result.matches }
    try {
      await writer.finish()
      const written = await read()
      if (Buffer.compare(original, written) === 0 || await replaceManifest(fs, url, original, written)) {
        return { id: result.id, saved: false }
      }
      return { id: result.id, saved: true, matches: result.matches, commit: { original, written, entries } }
    } catch {
      return { id: result.id, saved: false }
    }
  })
}

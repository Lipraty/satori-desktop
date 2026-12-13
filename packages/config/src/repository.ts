import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { FsError, type Fs } from '@cordisjs/fs'
import Include from '@cordisjs/include'
import type { Spec, SpecConfig } from '@cordisjs/spec'
import type { Context } from 'cordis'
import type { ConfigFailure, ConfigMutationResult } from '../shared/protocol.ts'
import type { ConfigDeclaration } from './groups.ts'
import type { PluginImports } from './imports.ts'

type Draft = ReturnType<typeof Include.draft>
type EditResult = ConfigFailure | void
export type EditManifest = (draft: Draft, entries: readonly ConfigDeclaration[]) => EditResult | Promise<EditResult>

function failure(message: string): ConfigFailure {
  return { ok: false, error: { kind: 'save', message } }
}

async function read(fs: Fs, url: URL) {
  try { return await fs.file(url).text() } catch (error) {
    if (error instanceof FsError && error.code === 'NotFound') return undefined
    throw error
  }
}

// Compare immediately before replacement, including when rolling a failed activation back.
async function replace(fs: Fs, url: URL, expected: string | undefined, contents: string) {
  const temp = new URL(`.satori-config-${randomUUID()}.tmp`, url)
  await fs.file(temp).write(contents, { mode: 0o600, exclusive: true })
  let published = false
  try {
    if ((await read(fs, url)) !== expected) return false
    await fs.rename(temp, url)
    published = true
    return true
  } finally {
    if (!published) await fs.remove(temp, { force: true })
  }
}

export async function initializeManifest(ctx: Context, url: URL, initial: ConfigDeclaration[]) {
  const fs = ctx.std.fs
  if (await read(fs, url) !== undefined) return
  const draft = Include.draft(ctx, url.href, initial)
  if (!await replace(fs, url, undefined, draft.dump(initial))) throw new Error('Plugin configuration changed during initialization.')
}

export class ConfigInclude extends Include {
  private pending: Promise<unknown> = Promise.resolve()
  private commits?: Map<Spec, Partial<SpecConfig>>
  private rejected?: string
  private readonly options: Include.Config & { imports: PluginImports, changed: () => void }

  constructor(ctx: Context, options: Include.Config & { imports: PluginImports, changed: () => void }) {
    super(ctx, options)
    this.options = options
    ctx.effect(() => () => this.pending)
  }

  // File notifications and editor operations must see the same committed revision.
  private enqueue<T>(run: () => Promise<T>) {
    const task = this.pending.then(run)
    this.pending = task.catch(() => {})
    return task
  }

  refresh() {
    return this.enqueue(async () => {
      if (!this.ctx.fiber.isRunning) return
      const source = await read(this.ctx.std.fs, this.url)
      if (source === undefined || source === this.rejected) return
      this.rejected = undefined
      if (source === this.source) return
      await this.reloadManifest()
    }).catch(() => this.ctx.logger.error('Could not refresh plugin configuration.'))
  }

  private async reloadManifest() {
    await super.refresh()
    await this.root
    if (this.ctx.get('rpc') || this.ctx.get('accountPermissions')) await this.options.imports.prepareEntries(this.entries)
    this.options.changed()
  }

  commit(spec: Spec, patch: Partial<SpecConfig>) {
    if (this.commits) this.commits.set(spec, { ...this.commits.get(spec), ...patch })
    else if (!this.rejected && this.ctx.fiber.isRunning) {
      super.commit(spec, patch)
      this.options.changed()
    }
  }

  mutate(operation: () => Promise<ConfigMutationResult> | ConfigMutationResult): Promise<ConfigMutationResult> {
    return this.enqueue(async () => {
      if (!this.ctx.fiber.isRunning) return failure('The plugin configuration is closed.')
      try { return await operation() } catch { return failure('Could not change the plugin declaration.') }
    })
  }

  save(edit: EditManifest) {
    return this.mutate(async () => {
      const fs = this.ctx.std.fs
      const commits = this.commits = new Map<Spec, Partial<SpecConfig>>()
      try {
        await this.flush()
        const original = await fs.file(this.url).text()
        const draft = Include.draft(this.ctx, this.url.href, original)
        const { entries } = draft
        const error = await edit(draft, entries)
        if (error) return error
        const unchanged = isDeepStrictEqual(entries, draft.entries)
        const written = unchanged ? original : draft.dump(draft.entries)
        if (!unchanged && !await replace(fs, this.url, original, written)) return failure('The configuration changed during editing.')
        try {
          await this.reloadManifest()
          if (this.ctx.fiber.isRunning && this.source === written) {
            this.rejected = undefined
            return { ok: true }
          }
        } catch { /* A rejected refresh requires the same rollback as an unreadable file. */ }
        commits.clear()
        if (!unchanged) {
          this.rejected = written
          const restored = await replace(fs, this.url, written, original)
          this.rejected = undefined
          if (this.ctx.fiber.isRunning) await this.reloadManifest()
          if (!restored) return failure('External configuration changes were kept.')
          if (this.source !== original) return failure('Restored the file but could not reload the previous configuration.')
        }
        return failure('Could not reload plugin configuration.')
      } finally {
        this.commits = undefined
        for (const [spec, patch] of commits) this.commit(spec, patch)
      }
    })
  }
}

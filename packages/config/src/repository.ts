import { createHmac, randomBytes } from 'node:crypto'
import Include from '@cordisjs/include'
import { type Spec, validateSpecConfig, type SpecConfig } from '@cordisjs/spec'
import type { Context, Fiber } from 'cordis'
import { parseDocument, stringify, type YAMLMap, type YAMLSeq, type SchemaOptions } from 'yaml'
import type { ConfigFailure, ConfigMutationResult } from '../shared/protocol.ts'
import { groupName, nested, treeIndex } from './groups.ts'

// Interpret the two tags supported by Include; this reader never writes YAML.
function rawCollection(node: YAMLMap.Parsed | YAMLSeq.Parsed) {
  const convert = node.toJSON.bind(node)
  // Custom collection tags wrap their contents, including when aliased.
  Object.defineProperty(node, 'toJSON', {
    value(key: unknown, ctx?: Parameters<YAMLSeq['toJSON']>[1]) {
      const result: { __rawValue?: unknown } = {}
      ctx?.onCreate?.(result)
      result.__rawValue = convert(key, ctx)
      return result
    },
  })
  return node
}
const customTags: NonNullable<SchemaOptions['customTags']> = [
  { tag: 'tag:yaml.org,2002:js', resolve: (source: string) => ({ __jsExpr: source }) },
  { tag: 'tag:yaml.org,2002:raw', collection: 'seq', resolve: rawCollection },
  { tag: 'tag:yaml.org,2002:raw', collection: 'map', resolve: rawCollection },
  { tag: 'tag:yaml.org,2002:raw', resolve: (source: string) => ({ __rawValue: source }) },
]

function readDeclarations(content: string, json: boolean): SpecConfig[] {
  let data: unknown
  if (json) data = JSON.parse(content)
  else {
    const document = parseDocument(content, { schema: 'core', customTags })
    if (document.errors.length || document.warnings.length) throw new Error('Invalid configuration file.')
    data = document.toJS()
  }
  const ids = new Set<string>()
  function check(entries: unknown): entries is SpecConfig[] {
    if (!Array.isArray(entries)) return false
    for (const entry of entries) {
      if (validateSpecConfig(entry).length || !entry.id || ids.has(entry.id)) return false
      ids.add(entry.id)
      if (entry.name === groupName && !check(nested(entry))) return false
    }
    return true
  }
  if (!check(data)) throw new Error('Invalid plugin declarations.')
  return data
}

function failure(message: string): ConfigFailure {
  return { ok: false, error: { kind: 'save', message } }
}

const reload = 'The running project may already have changed. Further configuration saves are disabled until you reload the project. Do not retry this change.'

type TreeIndex = ReturnType<typeof treeIndex>
type Verify = (index: TreeIndex) => 'saved' | 'unsaved' | 'conflict'
type Edit = () => Verify

export class ConfigInclude extends Include {
  private disk?: { content: string, entries: SpecConfig[] }
  private saving = Promise.resolve()
  private blocked?: string
  private readonly editKey = randomBytes(32)
  private readonly editBases = new WeakMap<SpecConfig, string>()
  private readonly fibers = new WeakMap<Spec, Fiber>()
  declare protected config: Include.Config & { changed: (declarations: boolean) => void }

  constructor(ctx: Context, options: ConfigInclude['config']) {
    super(ctx, options)
  }

  get declarations(): readonly SpecConfig[] { return this.disk?.entries ?? [] }
  get saveError() { return this.blocked }

  private blockSave(message: string): ConfigFailure {
    if (!this.blocked) {
      this.blocked = message
      this.config.changed(false)
    }
    return { ok: false, error: { kind: 'reload-required', message: this.blocked } }
  }

  // Include the original (not redacted) declaration without exposing its values
  // or a digest that could be used to guess a low-entropy secret offline.
  base(decl: SpecConfig): string {
    let base = this.editBases.get(decl)
    if (!base) {
      const value = nested(decl) ? { ...decl, config: undefined } : decl
      base = createHmac('sha256', this.editKey)
        .update(stringify(value, { sortMapEntries: true })).digest('base64url')
      this.editBases.set(decl, base)
    }
    return base
  }

  component(spec: Spec) { return this.fibers.get(spec) }

  report(type: 'apply' | 'reload' | 'unload', fiber: Fiber, spec: Spec) {
    super.report(type, fiber, spec)
    if (type !== 'unload') this.fibers.set(spec, fiber)
    else if (this.fibers.get(spec) === fiber) this.fibers.delete(spec)
    this.config.changed(false)
  }

  async read() {
    const content = await this.ctx.std.fs.file(this.url).text()
    if (content === this.disk?.content) return this.disk
    const entries = readDeclarations(content, this.url.pathname.endsWith('.json'))
    const disk = this.disk = { content, entries }
    this.config.changed(true)
    return disk
  }

  async refresh() {
    await super.refresh()
    try { await this.read() }
    catch { this.ctx.logger.warn('Could not read plugin configuration.') }
  }

  commit(spec: Spec, patch: Partial<SpecConfig>) {
    if (this.blocked) throw new Error(this.blocked)
    super.commit(spec, patch)
    void this.flush().then(() => this.read()).catch(() => this.ctx.logger.warn('Could not read plugin configuration.'))
  }

  // Serialize editors, validate against a disk snapshot, then let Include apply
  // and write. Its journal may remain pending when a write fails; only the file
  // itself establishes that the requested declaration has been saved.
  save(prepare: (index: TreeIndex) => ConfigFailure | Edit | Promise<ConfigFailure | Edit>,
    expected?: { id: string, base: string | undefined }): Promise<ConfigMutationResult> {
    const matchesBase = ({ byId }: TreeIndex) => {
      const decl = expected && byId.get(expected.id)
      return decl && this.base(decl) === expected?.base
    }
    const conflict = 'The declaration changed since you started editing. Your draft is kept. Review the changes or cancel the draft before editing again.'
    const task = this.saving.then(async (): Promise<ConfigMutationResult> => {
      if (this.blocked) return this.blockSave(this.blocked)
      try {
        await this.flush()
        const previous = this.disk
        let original = await this.read()
        if (previous && previous.content !== original.content) {
          await this.refresh()
          // An editor with a declaration base can still proceed when the
          // newly read changes concern a different declaration.
          if (!expected) return failure('The configuration changed during editing.')
          original = await this.read()
        }
        const index = treeIndex(original.entries)
        if (expected && !matchesBase(index)) return failure(conflict)
        const edit = await prepare(index)
        if (typeof edit !== 'function') return edit
        if (!this.ctx.fiber.isRunning) return failure('The plugin configuration is closed.')
        if (await this.ctx.std.fs.file(this.url).text() !== original.content) {
          await this.refresh()
          const latest = await this.read()
          if (!expected) return failure('The configuration changed during editing.')
          if (!matchesBase(treeIndex(latest.entries))) return failure(conflict)
        }
        const verify = edit()
        let saved
        try {
          await this.flush()
          saved = await this.read()
        } catch {
          // After an accepted edit, an unreadable file leaves persistence
          // uncertain. Another edit could drain Include's pending writes.
          return this.blockSave(`Could not confirm the configuration change was saved to disk. ${reload}`)
        }
        const outcome = verify(treeIndex(saved.entries))
        if (outcome === 'saved') return { ok: true }
        if (outcome === 'conflict') return failure(expected ? conflict : 'The configuration changed during editing.')
        return this.blockSave(`The requested configuration change was not saved to disk. ${reload}`)
      } catch {
        return failure('Could not change the plugin declaration.')
      }
    })
    this.saving = task.then(() => {})
    return task
  }
}

declare module '@satoriapp/rpc' {
  interface RpcRoutes {
    'ui.entry.list': () => UiPluginSnapshot
  }
  interface RpcEvents {
    'ui-entries-updated': UiPluginSnapshot
  }
}

export interface UiPluginEntry {
  readonly id: string
  readonly name: string
  readonly src?: string
  readonly css?: readonly string[]
}

export interface UiPluginSnapshot {
  readonly revision: number
  readonly entries: readonly UiPluginEntry[]
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null
}

function parseCounter(input: unknown, name: string): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 0)
    throw new TypeError(`Invalid UI plugin snapshot ${name}.`)
  return input
}

/** Validate and decode a root-relative asset path without normalizing away traversal. */
export function decodeUiAssetPath(input: unknown, prefix: string): string | undefined {
  if (typeof input !== 'string' || !input.startsWith(prefix) || /[?#\s\\]/.test(input))
    return
  let path: string[]
  try {
    path = input.slice(prefix.length).split('/').map(decodeURIComponent)
  } catch {
    return
  }
  if (path.some(part => !part || part === '.' || part === '..' || /[/\\%:\u0000-\u001f\u007f]/.test(part)))
    return
  return path.join('/')
}

export function parseUiPluginSnapshot(input: unknown): UiPluginSnapshot {
  if (!isRecord(input))
    throw new TypeError('Expected a UI plugin snapshot.')

  const revision = parseCounter(input.revision, 'revision')
  if (!Array.isArray(input.entries))
    throw new TypeError('Invalid UI plugin snapshot entries.')

  const ids = new Set<string>()
  const entries = input.entries.map((value, index): UiPluginEntry => {
    if (!isRecord(value))
      throw new TypeError(`Expected a UI plugin entry at index ${index}.`)
    if (typeof value.id !== 'string')
      throw new TypeError(`Invalid UI plugin entry ID at index ${index}.`)
    if (ids.has(value.id))
      throw new Error(`Duplicate UI plugin entry ID: ${value.id}`)
    if (typeof value.name !== 'string')
      throw new TypeError(`Invalid UI plugin entry name at index ${index}.`)
    ids.add(value.id)
    const { src, css } = value
    if (src !== undefined && !decodeUiAssetPath(src, '/entries/'))
      throw new TypeError(`Invalid UI plugin script URL at index ${index}.`)
    if (css !== undefined && (src === undefined || !Array.isArray(css)
      || !css.every(path => decodeUiAssetPath(path, '/entries/'))))
      throw new TypeError(`Invalid UI plugin stylesheet URLs at index ${index}.`)
    return { id: value.id, name: value.name,
      ...(src === undefined ? {} : { src: src as string }),
      ...(css === undefined ? {} : { css: css as string[] }),
    }
  })

  return { revision, entries }
}

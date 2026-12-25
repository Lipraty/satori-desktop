import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import ts from 'typescript'
import { dependencyFields, ifMissing, manifestName, readJson, stat, writeJson, yarn } from '../src/yarn.mjs'

const declaration = /\.d\.(?:ts|mts|cts)$/
const sourceExtension = /\.(?:ts|mts|cts|tsx)$/
const localProtocol = /^(?:workspace|portal|link|file):/
const ignored = /^(?:\.|node_modules$|__tests__$|tests?$|fixtures$|coverage$|cache$|data$|build$|scripts$|ui$|tsconfig(?:\..+)?\.json$|(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$)/
const entryFields = ['main', 'module', 'bin', 'exports', 'imports']

export function inside(root, path) {
  const child = relative(root, path)
  return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

function emitted(path) {
  return declaration.test(path) ? path : path.replace(sourceExtension, (ext) => ({
    '.ts': '.js', '.mts': '.mjs', '.cts': '.cjs', '.tsx': '.js',
  })[ext])
}

function entryPaths(value) {
  if (typeof value === 'string') return /^\.\/(?:ui|build)\//.test(value) ? undefined : emitted(value)
  if (Array.isArray(value)) return value.map(entryPaths).filter((entry) => entry !== undefined)
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).flatMap(([key, entry]) => {
      const mapped = key === 'types' ? entry : entryPaths(entry)
      return mapped === undefined ? [] : [[key, mapped]]
    })
    return entries.length ? Object.fromEntries(entries) : undefined
  }
  return value
}

function convertManifest(manifest, edges) {
  const output = { ...manifest }
  delete output.devDependencies
  delete output.resolutions
  delete output.workspaces
  for (const key of dependencyFields) {
    for (const [name, spec] of Object.entries(output[key] ?? {})) {
      if (!localProtocol.test(spec)) continue
      const target = edges.get(name)
      if (!target) throw new Error(`No installed local package satisfies ${manifest.name}: ${name}@${spec}`)
      // All workspace packages are published as versioned packages. The project
      // lock binds these versions to the exact tarballs included in the Bundle.
      const prefix = /^workspace:([~^])$/.exec(spec)?.[1] ?? ''
      const version = prefix + target.manifest.version
      output[key] = { ...output[key], [name]: target.manifest.name === name ? version : `npm:${target.manifest.name}@${version}` }
    }
  }
  return output
}

export async function collectLocal(project, installed, packed) {
  const linked = new Map()
  const visited = new Map()
  const dependents = []
  const origin = { source: project, manifest: await readJson(join(project, manifestName)), edges: new Map() }
  async function visit(item, scopes) {
    const required = item.manifest.dependencies ?? {}
    const optional = item.manifest.optionalDependencies ?? {}
    const peers = item.manifest.peerDependencies ?? {}
    const names = new Set([...Object.keys(required), ...Object.keys(optional), ...Object.keys(peers)])
    for (const name of names) {
      const skippable = Object.hasOwn(optional, name) || (!Object.hasOwn(required, name) && Object.hasOwn(peers, name))
      let found = false
      for (const [index, scope] of scopes.entries()) {
        const visible = join(scope, name)
        const source = await ifMissing(realpath(visible))
        if (!source) continue
        let next = visited.get(visible)
        if (!next) {
          const manifest = await ifMissing(readJson(join(source, manifestName)))
          if (!manifest) continue
          const local = (await stat(visible)).isSymbolicLink()
          next = { source, manifest, local, edges: new Map() }
          visited.set(visible, next)
          if (local) {
            const previous = linked.get(name)
            if (previous && previous.source !== source) throw new Error(`Multiple local sources for ${name}: ${previous.source}, ${source}`)
            linked.set(name, next)
          }
          await visit(next, [join(source, 'node_modules'), ...scopes.slice(index)])
        }
        found = true
        item.edges.set(name, next)
        dependents.push([item, name, next])
        break
      }
      if (!found && !skippable) throw new Error(`Install the workspace dependency ${name} for ${item.manifest.name} before building the Bundle`)
    }
  }
  await visit(origin, [join(project, 'node_modules'), join(installed, 'node_modules')])
  const published = new Map()
  const selectors = new Map()
  for (const [item, name, target] of dependents) {
    // Match the root resolution for packed upstreams, including equivalent
    // version ranges not present when the Bundle was built.
    if (packed.has(name)) {
      selectors.set(name, name)
      continue
    }
    if (!target.local) continue
    if (!published.has(item)) published.set(item, convertManifest(item.manifest, item.edges))
    const manifest = published.get(item)
    for (const field of dependencyFields) {
      const spec = manifest[field]?.[name]
      if (!spec) continue
      const descriptor = `${name}@${/^[\w+.-]+:/.test(spec) ? spec : `npm:${spec}`}`
      selectors.set(descriptor, name)
    }
  }
  const names = new Set(dependents.map(([, name]) => name))
  return { linked, selectors, names, projectManifest: published.get(origin) ?? convertManifest(origin.manifest, origin.edges) }
}

async function copyPackage(source, target, type) {
  await mkdir(target, { recursive: true })
  const stack = new Set()
  async function visit(from, to) {
    stack.add(from)
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const { name } = entry
      if (name === 'node_modules' || (from === source && (name === manifestName || ignored.test(name)))) continue
      const input = join(from, name)
      const output = join(to, name)
      const resolved = entry.isSymbolicLink() ? await realpath(input) : input
      const metadata = entry.isSymbolicLink() ? await stat(resolved) : entry
      if (!inside(source, resolved) || stack.has(resolved)) throw new Error(`Invalid package asset link ${input}`)
      if (metadata.isDirectory()) {
        await mkdir(output)
        await visit(resolved, output)
      } else if (sourceExtension.test(name) && !declaration.test(name)) {
        if (relative(source, input).split(sep)[0] === 'dist') continue
        const result = ts.transpileModule(await readFile(resolved, 'utf8'), {
          fileName: input,
          reportDiagnostics: true,
          compilerOptions: {
            target: ts.ScriptTarget.ES2024,
            module: name.endsWith('.mts') || (!name.endsWith('.cts') && type === 'module') ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
            jsx: ts.JsxEmit.ReactJSX,
            rewriteRelativeImportExtensions: true,
            verbatimModuleSyntax: true,
          },
        })
        const errors = result.diagnostics?.filter(({ category }) => category === ts.DiagnosticCategory.Error)
        if (errors?.length) throw new Error(`${input}: ${errors.map((item) => ts.flattenDiagnosticMessageText(item.messageText, '\n')).join('\n')}`)
        await writeFile(emitted(output), result.outputText, { mode: (await stat(resolved)).mode })
      } else if (metadata.isFile()) await copyFile(resolved, output)
    }
    stack.delete(from)
  }
  await visit(source, target)
}

export async function packPackage(item, stage, output, release) {
  const manifest = convertManifest(item.manifest, item.edges)
  for (const key of entryFields) {
    if (!Object.hasOwn(manifest, key)) continue
    const paths = entryPaths(manifest[key])
    if (paths === undefined) delete manifest[key]
    else manifest[key] = paths
  }
  // Do not run workspace release hooks. Install hooks of registry packages are
  // handled by Yarn when it installs the project, not by this pack step.
  delete manifest.scripts
  delete manifest.private
  await copyPackage(item.source, stage, manifest.type)
  await writeJson(join(stage, manifestName), manifest)
  await writeFile(join(stage, 'yarn.lock'), '')
  const archive = join(dirname(stage), `${manifest.name.replaceAll(/[@/]/g, '-')}.tgz`)
  await yarn(stage, ['pack', '--out', archive], { release, offline: true, build: true })
  const hash = createHash('sha256')
  for await (const data of createReadStream(archive)) hash.update(data)
  const spec = `.yarn/satori-packages/${manifest.name.replaceAll(/[@/]/g, '-')}-${hash.digest('hex')}.tgz`
  await rename(archive, join(output, spec))
  return `file:./${spec}`
}

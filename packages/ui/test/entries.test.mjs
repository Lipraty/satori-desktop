import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import Rpc from '@satoriapp/rpc'
import { parseUiPluginSnapshot, UI } from '@satoriapp/ui/server'
import UiPluginLoader from '../ui/connection/loader.ts'
import { Context } from 'cordis'

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'satori-ui-entries-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

function declare(root, name, prod, dev = prod) {
  return root.inject(['ui'], ctx => { ctx.ui.entry({ name, prod, dev }) })
}

const entry = (id, name = id) => ({ id, name, src: `/entries/${name}/index.js` })

class StyleLink {
  constructor(links) { this.links = links }
  remove() { this.links.delete(this) }
}

test('the same named module mounts twice and shares ESM and CSS until both declarations are withdrawn', async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const directory = await temporaryDirectory(t)
  const dist = join(directory, 'dist')
  await mkdir(join(dist, 'assets'), { recursive: true })
  await mkdir(join(dist, '.vite'))
  const rpc = await root.use(Rpc)
  await root.use(UI)
  const module = pathToFileURL(join(dist, 'index.js'))
  const original = 'import "./assets/dep.js"; export default () => {};'
  await Promise.all([
    writeFile(module, original),
    writeFile(join(dist, 'assets/dep.js'), 'export const version = 1;'),
    writeFile(join(dist, 'assets/dep.css'), '.plugin { color: blue }'),
    writeFile(join(dist, 'assets/unlisted.js'), 'not part of the graph'),
    writeFile(join(dist, '.vite/manifest.json'), JSON.stringify({
      'ui/index.ts': { file: 'index.js', isEntry: true, imports: ['dep'] },
      dep: { file: 'assets/dep.js', css: ['assets/dep.css'] },
    })),
  ])
  const first = declare(root, 'feature', module)
  const second = declare(root, 'feature', module)
  await Promise.all([first, second])
  const [firstEntry, secondEntry] = rpc.invoke('ui.entry.list').entries
  assert.notEqual(firstEntry.id, secondEntry.id)
  assert.equal(firstEntry.src, secondEntry.src)
  const { src, css } = firstEntry
  const base = src.slice(0, src.lastIndexOf('/') + 1)
  assert.equal(await (await root.ui.asset(src)).text(), original)
  assert.equal(await (await root.ui.asset(css[0])).text(), '.plugin { color: blue }')
  for (const path of [
    `${base}assets/unlisted.js`, `${base}.vite/manifest.json`, `${base}assets/../index.js`,
    `${base}%2e%2e/index.js`, `${base}assets%2fdep.js`, `${base}assets%252fdep.js`,
  ]) assert.equal(await root.ui.asset(path), undefined, path)

  const links = new Set()
  globalThis.document = {
    createElement: () => new StyleLink(links),
    head: { append(link) { links.add(link); queueMicrotask(() => link.onload()) } },
  }
  t.after(() => { delete globalThis.document })
  const mounted = new Set()
  let loads = 0
  await root.use(UiPluginLoader, {
    async load() {
      loads++
      return { default(ctx) { mounted.add(ctx); return () => { mounted.delete(ctx) } } }
    },
  })
  await setImmediate()
  assert.equal(loads, 1)
  assert.equal(links.size, 1)
  assert.equal(mounted.size, 2)
  const [, remaining] = mounted

  await writeFile(join(dist, 'assets/dep.js'), 'export const version = 2;')
  await first.dispose()
  await setImmediate()
  assert.deepEqual([...mounted], [remaining])
  assert.deepEqual(rpc.invoke('ui.entry.list').entries.map(({ id }) => id), [secondEntry.id])
  assert.deepEqual(Array.from(links, link => link.href), css)
  assert.equal(await (await root.ui.asset(`${base}assets/dep.js`)).text(), 'export const version = 1;')

  await second.dispose()
  await setImmediate()
  assert.equal(mounted.size, 0)
  assert.equal(links.size, 0)
  assert.equal(await root.ui.asset(src), undefined)
  assert.equal(await root.ui.asset(css[0]), undefined)

  await declare(root, 'feature', module)
  const next = rpc.invoke('ui.entry.list').entries[0]
  assert.notEqual(next.src, src)
  const dep = new URL('assets/dep.js', new URL(next.src, 'https://fixture.test')).pathname
  assert.equal(await (await root.ui.asset(dep)).text(), 'export const version = 2;')
})

test('a withdrawn declaration cannot be revived by its pending import', async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const directory = await temporaryDirectory(t)
  const old = pathToFileURL(join(directory, 'old.js'))
  const newModule = pathToFileURL(join(directory, 'new.js'))
  await Promise.all([writeFile(old, 'export default 0'), writeFile(newModule, 'export default 1')])
  await root.use(Rpc)
  await root.use(UI)
  const declaration = declare(root, 'feature', old)
  await declaration
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const mounted = new Set()
  function moduleFor(name) {
    return { default() { mounted.add(name); return () => { mounted.delete(name) } } }
  }
  await root.use(UiPluginLoader, {
    async load(src) {
      if (src.endsWith('/old.js')) {
        started.resolve()
        return pending.promise
      }
      return moduleFor('new')
    },
  })
  await started.promise
  await declaration.dispose()
  const replacement = declare(root, 'feature', newModule)
  await replacement
  await setImmediate()
  assert.deepEqual([...mounted], ['new'])
  pending.resolve(moduleFor('old'))
  await setImmediate()
  assert.deepEqual([...mounted], ['new'])
  await replacement.dispose()
  await setImmediate()
  assert.equal(mounted.size, 0)
})

test('production only exposes the declared ESM graph and an invalid entry does not fail its owner', async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const directory = await temporaryDirectory(t)
  const dist = join(directory, 'dist')
  await mkdir(dist)
  const module = pathToFileURL(join(dist, 'index.js'))
  const outside = join(directory, 'outside.js')
  await writeFile(module, 'export default () => {};')
  await writeFile(outside, 'export default "outside";')
  await symlink(outside, join(dist, 'symlink.js'))
  const rpc = await root.use(Rpc)
  await root.use(UI)
  await declare(root, 'plain', module, pathToFileURL(outside))
  await declare(root, 'escape', pathToFileURL(join(dist, 'symlink.js')))
  const [plain, escape] = rpc.invoke('ui.entry.list').entries
  assert.equal(await (await root.ui.asset(plain.src)).text(), 'export default () => {};')
  const neighbor = new URL('symlink.js', new URL(plain.src, 'https://fixture.test')).pathname
  assert.equal(await root.ui.asset(neighbor), undefined)
  assert.equal(escape.src, undefined)
})

test('remote-looking or normalized traversal script and style paths are rejected', () => {
  for (const src of [
    'https://remote.test/entries/main.js', '//remote.test/entries/main.js',
    '/entries/%2e%2e/main.js', '/entries/%2fremote.test/main.js', '/entries/test\\main.js',
  ]) {
    const unsafe = { id: 'entry', name: 'entry', src }
    assert.throws(() => parseUiPluginSnapshot({ revision: 1, entries: [unsafe] }), /script URL/)
    assert.throws(() => parseUiPluginSnapshot({
      revision: 1, entries: [{ ...unsafe, src: '/entries/test/main.js', css: [src] }],
    }), /stylesheet URLs/)
  }
})

test('script and mount failures leave other entry instances running', async t => {
  const root = new Context()
  const initial = Promise.withResolvers()
  const results = []
  t.after(() => root.fiber.dispose())
  const rpc = await root.use(Rpc)
  rpc.handle('ui.entry.list', () => initial.promise)
  await root.use(UiPluginLoader, {
    onEntryError: entry => results.push(entry.name),
    onError: error => results.push(error.message),
    async load(src) {
      const name = src.split('/')[2]
      if (name === 'bad-script') throw new Error('Entry import failed')
      return { default() {
        if (name === 'bad-mount') throw new Error('Entry mount failed')
        results.push(name)
        return () => { results.push(`unmounted ${name}`) }
      } }
    },
  })
  const good = entry('good', 'healthy')
  rpc.emit('ui-entries-updated', { revision: 1, entries: [good] })
  initial.reject(new Error('Outdated RPC failure'))
  await setImmediate()
  rpc.emit('ui-entries-updated', { revision: 2, entries: [good, entry('bad-script'), entry('bad-mount')] })
  await setImmediate()
  assert.deepEqual([...results].sort(), ['bad-mount', 'bad-script', 'healthy'])
  rpc.emit('ui-entries-updated', { revision: 3, entries: [good, entry('bad-script', 'recovered')] })
  await setImmediate()
  assert.equal(results.at(-1), 'recovered')
  assert.equal(results.filter(name => name === 'healthy').length, 1)
})

test('reconnect preserves unchanged entries and ignores a superseded snapshot', async t => {
  const root = new Context()
  const events = new EventEmitter()
  const outdated = Promise.withResolvers()
  const mounted = new Map()
  const stable = entry('stable')
  const retired = entry('retired')
  const snapshot = (revision, ...entries) => ({ revision, entries })
  t.after(() => root.fiber.dispose())
  const rpc = await root.use(Rpc)
  let initial = outdated.promise
  rpc.handle('ui.entry.list', () => initial)
  await root.use(UiPluginLoader, {
    onDisconnect(listener) {
      events.on('disconnect', listener)
      return () => events.off('disconnect', listener)
    },
    onReconnect(listener) {
      events.on('reconnect', listener)
      return () => events.off('reconnect', listener)
    },
    async load(src) {
      const name = src.split('/')[2]
      return { default(ctx) {
        mounted.set(name, ctx)
        return () => { mounted.delete(name) }
      } }
    },
  })
  rpc.emit('ui-entries-updated', snapshot(9, stable, retired))
  await setImmediate()
  const oldScope = mounted.get('stable')
  events.emit('disconnect')
  await setImmediate()
  assert.ok(mounted.has('retired'))
  initial = Promise.resolve(snapshot(1, stable, entry('new')))
  events.emit('reconnect')
  await setImmediate()
  outdated.resolve(snapshot(10, entry('stale')))
  await setImmediate()
  assert.deepEqual([...mounted.keys()], ['stable', 'new'])
  assert.equal(mounted.get('stable'), oldScope)
})

test('explicit development declarations compile and refresh their own source graph', { timeout: 15_000 }, async t => {
  const root = new Context()
  t.after(() => root.fiber.dispose())
  const directory = await temporaryDirectory(t)
  const dev = pathToFileURL(join(directory, 'feature.ts'))
  const prod = pathToFileURL(join(directory, 'feature.js'))
  const style = join(directory, 'feature.css')
  await Promise.all([
    writeFile(dev, `import './feature.css'; const label: string = 'from development'; export default () => label;`),
    writeFile(prod, `export default () => 'from production';`),
    writeFile(style, '.feature { color: red }'),
  ])
  const rpc = await root.use(Rpc)
  await root.use(UI, { dev: true })
  function nextOutput(previous) {
    const ready = Promise.withResolvers()
    const dispose = rpc.on('ui-entries-updated', (snapshot) => {
      const output = snapshot.entries[0]
      if (!output?.src || output.src === previous) return
      dispose()
      ready.resolve(output)
    })
    return ready.promise
  }
  const ready = nextOutput()
  const plugin = declare(root, 'feature', prod, dev)
  await plugin
  const first = await ready
  assert.match(await (await root.ui.asset(first.src)).text(), /from development/)
  assert.match(await (await root.ui.asset(first.css[0])).text(), /red/)
  const next = nextOutput(first.src)
  await writeFile(style, '.feature { color: blue }')
  const updated = await next
  assert.equal(updated.id, first.id)
  assert.match(await (await root.ui.asset(updated.css[0])).text(), /blue/)
  assert.equal(await root.ui.asset(first.src), undefined)
  await plugin.dispose()
  assert.equal(await root.ui.asset(updated.src), undefined)
})

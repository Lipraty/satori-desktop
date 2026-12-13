import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import Fs from '@cordisjs/fs'
import NodeFs from '@cordisjs/fs-node'
import { ConfigTreeServer } from '@satoriapp/config'
import { Rpc } from '@satoriapp/rpc'
import { Context, defineComponent } from 'cordis'
import Schema from 'schemastery'

async function harness(t, initial, plugins = {}, FileSystem = NodeFs) {
  const directory = await mkdtemp(join(tmpdir(), 'satori-settings-'))
  let router
  const changes = []
  let stack
  t.after(async () => {
    await stack?.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  async function start() {
    stack = new Context().use(async ctx => {
      await ctx.use(Fs, { baseUrl: pathToFileURL(directory + sep).href })
      await ctx.use(FileSystem)
      router = await ctx.use(Rpc)
      ctx.on('config/changed', data => { changes.push(data) })
      await ctx.use(ConfigTreeServer, { initial, plugins })
    })
    await stack
    return stack.ctx
  }
  const call = (route, params, controller) => router.invoke('config.' + route, params, controller)
  const info = id => call('snapshot').entries.find(entry => entry.id === id)
  return { directory, file: join(directory, 'satori.yml'), start, stop: () => stack.dispose(), call, info, changes }
}

async function until(predicate, signal) {
  for (;;) {
    const result = await predicate()
    if (result) return result
    await setTimeout(10, undefined, { signal })
  }
}

test('rejects invalid settings without disclosing secret values', { timeout: 3000 }, async t => {
  let active
  const component = defineComponent({
    Config: Schema.object({
      limit: Schema.number().min(1).max(5).default(3),
      credential: Schema.union(['schema-token', 'other-token']).role('secret').default('schema-token'),
    }),
    apply(ctx, config) {
      active = config
      ctx.on('internal/update', next => { active = next })
    },
  })
  const app = await harness(t, [{ id: 'limited', name: 'test:limited' }], { 'test:limited': { component, label: 'Limited' } })
  await app.start()
  await until(() => app.info('limited')?.state === 'active', t.signal)
  const original = await readFile(app.file, 'utf8')
  const limit = await app.call('update', { id: 'limited', config: { limit: 6 } })
  assert.equal(limit.error.kind, 'field')
  assert.deepEqual(limit.error.path, ['config', 'limit'])
  const secret = await app.call('update', { id: 'limited', config: { limit: 4, credential: 'invalid-token' } })
  assert.deepEqual(secret.error.path, ['config', 'credential'])
  assert.doesNotMatch(JSON.stringify([secret, app.call('snapshot'), app.changes]), /schema-token|other-token|invalid-token/)
  assert.equal(await readFile(app.file, 'utf8'), original)
  assert.deepEqual(active, { limit: 3, credential: 'schema-token' })
})

test('restores the manifest after a failed live reload and accepts the same edit on retry', { timeout: 3000 }, async t => {
  let failNextReload = false
  let unreadable
  class ReloadFailingFs extends NodeFs {
    async rename(source, target) {
      await super.rename(source, target)
      if (failNextReload) {
        failNextReload = false
        unreadable = target.href
      }
    }

    async read(url, options) {
      if (url.href === unreadable) {
        unreadable = undefined
        throw new Error('Injected manifest read failure')
      }
      return super.read(url, options)
    }
  }
  let active
  const component = defineComponent({
    Config: Schema.object({ value: Schema.string().required() }),
    apply(ctx, config) {
      active = config.value
      ctx.on('internal/update', next => { active = next.value })
    },
  })
  const app = await harness(t, [{ id: 'plugin', name: 'test:plugin', config: { value: 'before' } }],
    { 'test:plugin': { label: 'Plugin', component } }, ReloadFailingFs)
  await app.start()
  await until(() => app.info('plugin')?.state === 'active', t.signal)
  const original = await readFile(app.file, 'utf8')
  const edit = { id: 'plugin', config: { value: 'after' } }
  failNextReload = true
  assert.equal((await app.call('update', edit)).error.kind, 'save')
  assert.equal(await readFile(app.file, 'utf8'), original)
  assert.equal(active, 'before')

  assert.equal((await app.call('update', edit)).ok, true)
  await until(() => active === 'after', t.signal)
})

test('keeps an edited plugin disabled across restart and restores only the retained secrets', { timeout: 3000 }, async t => {
  const schema = Schema.object({
    label: Schema.string().default('before'),
    auth: Schema.object({ token: Schema.string().role('secret') }).default({ token: 'bundled-secret' }),
    backup: Schema.object({ token: Schema.string().role('secret') }).default({ token: 'backup-secret' }),
    remembered: Schema.string().role('secret'),
    tokens: Schema.array(Schema.string().role('secret')),
  })
  const masked = { $secret: 'keep' }
  const component = defineComponent({
    Config: schema,
    apply(ctx, config) {
      ctx.provide('test:preferences', config)
    },
  })
  const app = await harness(t, [{ id: 'prefs', name: 'test:preferences', config: {
    auth: { token: 'local-secret' }, remembered: 'omitted-secret', tokens: ['first-secret', 'second-secret'],
  } }], { 'test:preferences': { component, label: 'Preferences' } })
  await app.start()
  await until(() => app.info('prefs')?.state === 'active', t.signal)
  const { tokens } = app.info('prefs').config
  await app.call('update', { id: 'prefs', disabled: true, config: {
    label: 'after', auth: { token: '' }, backup: { token: null }, tokens: tokens.slice(1),
  } })
  await app.stop()

  const ctx = await app.start()
  const { state, config } = app.info('prefs')
  assert.deepEqual([state, config.auth.token, config.backup.token, config.remembered, config.tokens],
    ['stopped', masked, undefined, masked, [{ ...masked, index: 0 }]])

  await app.call('update', { id: 'prefs', disabled: false })
  await until(() => app.info('prefs')?.state === 'active', t.signal)
  assert.deepEqual(ctx.get('test:preferences'), {
    label: 'after', auth: { token: 'local-secret' }, backup: { token: '' },
    remembered: 'omitted-secret', tokens: ['second-secret'],
  })
})

test('watches external declarations created inside disabled groups and unloads them on removal', { timeout: 5000 }, async t => {
  const app = await harness(t, [])
  await writeFile(join(app.directory, 'fixture.mjs'), `
export default {
  apply(ctx, config) {
    ctx.provide('test:result', config.value)
  },
}
`)
  const ctx = await app.start()
  await app.call('create', { id: 'tools', name: '@cordisjs/group', disabled: true })
  await app.call('create', { parent: 'tools', id: 'fixture', name: './fixture.mjs', config: { value: 'before' } })
  assert.deepEqual([app.info('fixture').parent, app.info('fixture').state], ['tools', 'stopped'])
  await app.call('update', { id: 'tools', disabled: false })
  await until(() => ctx.get('test:result') === 'before', t.signal)
  await writeFile(app.file, (await readFile(app.file, 'utf8')).replace('before', 'after'))
  await until(() => ctx.get('test:result') === 'after', t.signal)
  await app.call('remove', { id: 'tools' })
  await until(() => ctx.get('test:result') === undefined, t.signal)
})

test('reports missing dependencies and recovers a failed plugin after an RPC edit', { timeout: 5000 }, async t => {
  const component = defineComponent({
    inject: ['test:dependency'],
    apply(ctx, config) {
      if (!config?.value) throw new Error('Missing fixture value')
      ctx.provide('test:result', config.value)
    },
  })
  const app = await harness(t, [{ id: 'fixture', name: 'test:fixture' }], {
    'test:fixture': { component, label: 'Fixture' },
  })
  const ctx = await app.start()
  await until(() => app.info('fixture')?.state === 'pending', t.signal)
  assert.deepEqual(app.info('fixture').inject.missing, ['test:dependency'])
  await ctx.use(ctx => { ctx.provide('test:dependency', true) })
  await until(() => app.changes.some(snapshot =>
    snapshot.entries.find(entry => entry.id === 'fixture')?.error === 'Missing fixture value'), t.signal)
  await app.call('update', { id: 'fixture', config: { value: 'from RPC' } })
  await until(() => ctx.get('test:result') === 'from RPC', t.signal)
})

test('resolves installed ESM packages and relative modules independently across live homes', { timeout: 5000 }, async t => {
  const initial = [{ id: 'include', name: '@cordisjs/include', config: { path: 'nested/declarations.yml' } }]
  const [first, second] = await Promise.all([harness(t, initial), harness(t, initial)])
  for (const [app, identity] of [[first, 'first'], [second, 'second']]) {
    const nested = join(app.directory, 'nested')
    const plugin = join(app.directory, 'node_modules', 'fixture-plugin')
    await mkdir(nested)
    await mkdir(plugin, { recursive: true })
    await writeFile(join(plugin, 'package.json'), JSON.stringify({
      name: 'fixture-plugin', exports: { './worker': { import: './entry.mjs', require: './not-available.cjs' } },
    }))
    await writeFile(join(plugin, 'entry.mjs'), `
      export default { apply(ctx) { ctx.provide('test:installed', ${JSON.stringify(identity)}) } }
    `)
    await writeFile(join(nested, 'relative.mjs'), `
      export default { inject: ['test:installed'], apply(ctx) { ctx.provide('test:nested', ctx.get('test:installed') + '-nested') } }
    `)
    await writeFile(join(nested, 'declarations.yml'), `
- id: installed
  name: fixture-plugin/worker
- id: relative
  name: ./relative.mjs
`)
  }
  const [a, b] = await Promise.all([first.start(), second.start()])
  await until(() => a.get('test:nested') === 'first-nested' && b.get('test:nested') === 'second-nested', t.signal)
  await first.stop()
  await second.call('update', { id: 'include', disabled: true })
  await until(() => b.get('test:nested') === undefined, t.signal)
  await second.call('update', { id: 'include', disabled: false })
  await until(() => b.get('test:nested') === 'second-nested', t.signal)
})

test('scoped account writes retain hidden fields and cannot rebase onto a replacement plugin', { timeout: 3000 }, async t => {
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  t.after(resume.resolve)
  const schema = Schema.object({
    address: Schema.string().required(),
    auth: Schema.object({ token: Schema.string().role('secret').required() }).required(),
  })
  let active
  const adapter = defineComponent({
    Config: {
      '~standard': {
        version: 1,
        vendor: 'fixture',
        validate(config) {
          if (config.address === 'uncommitted') {
            entered.resolve()
            return resume.promise.then(() => schema['~standard'].validate(config))
          }
          return schema['~standard'].validate(config)
        },
      },
    },
    apply(ctx, config) {
      active = config
      ctx.on('internal/update', next => { active = next })
    },
  })
  const app = await harness(t, [{
    id: 'account', name: 'test:adapter', config: { address: 'before', auth: { token: 'hidden-token' } },
  }], { 'test:adapter': { component: adapter, label: 'Adapter' } })
  const ctx = await app.start()
  await until(() => app.info('account')?.state === 'active', t.signal)
  const accounts = ctx.get('configTree').transactions
  await accounts.update({ id: 'account', config: { address: 'saved' } }, 'test:adapter')
  const saved = await readFile(app.file, 'utf8')
  assert.deepEqual(active, { address: 'saved', auth: { token: 'hidden-token' } })

  const replacement = saved.replace('test:adapter', './replacement.mjs')
  const saving = accounts.update({ id: 'account', config: { address: 'uncommitted' } }, 'test:adapter')
  await entered.promise
  try {
    await writeFile(app.file, replacement)
  } finally {
    resume.resolve()
  }
  assert.equal((await saving).error.kind, 'save')
  assert.equal((await accounts.remove('account', 'test:adapter')).error.kind, 'entry')
  assert.equal(await readFile(app.file, 'utf8'), replacement)
})

async function fixturePackage(parent, name, metadata, source) {
  const directory = join(parent, 'node_modules', name)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name, exports: './index.mjs', ...metadata }))
  await writeFile(join(directory, 'index.mjs'), source)
  return directory
}

async function groupFixture(directory, value) {
  const name = 'fixture-kit'
  const packageDirectory = await fixturePackage(directory, name, { cordis: { group: true }, dependencies: { 'fixture-worker': '*' } }, `
    export { default } from ${JSON.stringify(import.meta.resolve('@cordisjs/group'))}
    export const initial = [{
      id: 'nested', name: '@cordisjs/group', config: { __rawValue: [
        { id: 'worker', name: 'fixture-worker', config: { value: ${JSON.stringify(value)}, token: 'kit-secret' } },
      ] },
    }]
  `)
  const worker = source => `
    import Schema from ${JSON.stringify(import.meta.resolve('schemastery'))}
    import { Spec } from ${JSON.stringify(import.meta.resolve('@cordisjs/spec'))}
    export default {
      Config: Schema.object({
        value: Schema.string().required(),
        token: Schema.string().role('secret'),
      }),
      apply(ctx, config) {
        const entry = ctx[Spec.key].config.id
        ctx.on('internal/update', next => { config = next })
        ctx.on('fixture/worker', id => id === entry ? [${JSON.stringify(source)}, config.value, config.token] : undefined)
      },
    }
  `
  await fixturePackage(packageDirectory, 'fixture-worker', {}, worker('package'))
  await fixturePackage(directory, 'fixture-worker', {}, worker('project'))
  return name
}

test('adds package groups once and resolves nested defaults from the package and edits from the project', { timeout: 5000 }, async t => {
  let rejectRename = false
  class FailingFs extends NodeFs {
    async rename(source, target) {
      if (rejectRename) {
        rejectRename = false
        throw new Error('Fixture manifest replacement failed')
      }
      return super.rename(source, target)
    }
  }
  const app = await harness(t, [], {}, FailingFs)
  const name = await groupFixture(app.directory, 'before')
  const unused = join(app.directory, 'unused-loaded')
  await fixturePackage(app.directory, 'fixture-unused', { cordis: {} }, `
    import { writeFile } from 'node:fs/promises'
    await writeFile(${JSON.stringify(unused)}, 'loaded')
    throw new Error('Discovery must not evaluate this entry')
  `)
  await writeFile(app.file, `- id: first\n  name: ${name}\n`)
  const ctx = await app.start()
  const tree = ctx.get('configTree')
  const worker = id => ctx.bail('fixture/worker', id)
  const first = 'first:nested:worker'
  const second = 'second:nested:worker'
  await tree.settle()
  assert.deepEqual(worker(first), ['package', 'before', 'kit-secret'])
  assert.equal(app.info('first').name, name)
  assert.equal(app.info(first).name, 'fixture-worker')
  assert.deepEqual(app.info(first).config.token, { $secret: 'keep' })
  assert.ok(app.call('snapshot').catalog.some(entry => entry.name === 'fixture-unused'))
  await assert.rejects(stat(unused), { code: 'ENOENT' })

  let previous = await readFile(app.file, 'utf8')
  rejectRename = true
  assert.equal((await app.call('create', { name, id: 'second' })).error.kind, 'save')
  assert.equal(await readFile(app.file, 'utf8'), previous)
  assert.equal(app.info('second'), undefined)
  assert.equal(worker(second), undefined)

  assert.equal((await app.call('create', { name, id: 'second', disabled: true })).ok, true)
  assert.equal(app.info(second)?.state, 'stopped')
  assert.equal(worker(second), undefined)
  assert.equal((await app.call('create', {
    parent: 'first:nested', name: 'fixture-worker', id: 'project-worker', config: { value: 'local' },
  })).ok, true)
  await tree.settle()
  assert.deepEqual(worker('project-worker')?.slice(0, 2), ['project', 'local'])

  previous = await readFile(app.file, 'utf8')
  rejectRename = true
  const change = { id: first, config: { value: 'edited', token: app.info(first).config.token } }
  assert.equal((await app.call('update', change)).error.kind, 'save')
  assert.equal(await readFile(app.file, 'utf8'), previous)
  assert.deepEqual(worker(first), ['package', 'before', 'kit-secret'])
  assert.equal((await app.call('update', change)).ok, true)
  await tree.settle()
  assert.deepEqual(worker(first), ['package', 'edited', 'kit-secret'])
  assert.doesNotMatch(JSON.stringify(app.call('snapshot')), /kit-secret/)

  assert.equal((await app.call('remove', { id: 'first:nested' })).ok, true)
  await tree.settle()
  assert.equal(worker(first), undefined)
  assert.equal(worker('project-worker'), undefined)
  const saved = await readFile(app.file, 'utf8')
  await app.stop()

  // Build the next installation at a new path so Node's process-wide ESM cache
  // can't hide a changed package entry point during this simulated upgrade.
  const upgraded = await harness(t, [])
  await groupFixture(upgraded.directory, 'upgraded')
  await writeFile(upgraded.file, saved)
  const reloaded = await upgraded.start()
  const reloadedTree = reloaded.get('configTree')
  assert.equal(await readFile(upgraded.file, 'utf8'), saved)
  assert.equal(upgraded.info('first')?.isGroup, true)
  assert.equal(upgraded.call('snapshot').entries.some(entry => entry.parent === 'first'), false)
  assert.equal(upgraded.info(second)?.state, 'stopped')
  assert.equal((await upgraded.call('update', { id: 'second', disabled: false })).ok, true)
  assert.equal((await upgraded.call('create', { name, id: 'new-version' })).ok, true)
  await reloadedTree.settle()
  assert.deepEqual(reloaded.bail('fixture/worker', second), ['package', 'before', 'kit-secret'])
  assert.deepEqual(reloaded.bail('fixture/worker', 'new-version:nested:worker'), ['package', 'upgraded', 'kit-secret'])
})

test('initializes package groups supplied when a project file does not exist', { timeout: 3000 }, async t => {
  const app = await harness(t, [{ id: 'initial', name: 'fixture-kit' }])
  await groupFixture(app.directory, 'initial value')
  const ctx = await app.start()
  await ctx.get('configTree').settle()
  assert.deepEqual(ctx.bail('fixture/worker', 'initial:nested:worker'), ['package', 'initial value', 'kit-secret'])
  if (process.platform !== 'win32') assert.equal((await stat(app.file)).mode & 0o777, 0o600)
})

test('RPC edits cannot submit executable manifest source', { timeout: 3000 }, async t => {
  const app = await harness(t, [{ id: 'group', name: '@cordisjs/group', config: { __rawValue: [] } }])
  await app.start()
  const original = await readFile(app.file, 'utf8')
  const module = await app.call('create', { name: 'data:text/javascript,export default {}' })
  assert.deepEqual(module.error.path, ['name'])
  const expression = { 'test:service': { __jsExpr: 'true' } }
  for (const field of ['inject', 'intercept']) {
    const result = await app.call('update', { id: 'group', [field]: expression })
    assert.deepEqual(result.error.path, [field])
  }
  assert.equal(await readFile(app.file, 'utf8'), original)
})

test('streams the current configuration and its changes without changing one-shot reads', { timeout: 3000 }, async t => {
  const app = await harness(t, [])
  await app.start()
  await until(() => app.changes[0], t.signal)
  const controller = new AbortController()
  const watch = app.call('snapshot', { watch: true }, controller)
  try {
    assert.deepEqual(await watch.next(), { value: app.call('snapshot'), done: false })
    assert.equal((await app.call('create', { name: '@cordisjs/group', id: 'new-group' })).ok, true)
    const update = await watch.next()
    assert.equal(update.done, false)
    assert.equal(update.value.entries.find(entry => entry.id === 'new-group')?.isGroup, true)
    assert.deepEqual(app.call('snapshot'), update.value)
  } finally {
    controller.abort()
    await watch.return()
  }
})

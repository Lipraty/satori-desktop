import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import Fs from '@cordisjs/fs'
import NodeFs from '@cordisjs/fs-node'
import { ConfigTreeServer } from '@satoriapp/config'
import { Rpc } from '@satoriapp/rpc'
import { Context, defineComponent } from 'cordis'
import Schema from 'schemastery'

async function settings(t, directory, FileSystem = NodeFs) {
  const ctx = new Context()
  const changes = []
  t.after(() => ctx.fiber.dispose())
  await ctx.use(Fs, { baseUrl: pathToFileURL(directory + sep).href })
  await ctx.use(FileSystem)
  const router = await ctx.use(Rpc)
  ctx.on('config/changed', snapshot => { changes.push(snapshot) })
  return { ctx, changes, call: (name, params) => router.invoke(`config.${name}`, params) }
}

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'satori-config-tree-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

async function until(predicate, signal) {
  while (!predicate()) await setTimeout(5, undefined, { signal })
}

test('a failed manifest replacement leaves configuration, enabled state and isolation unchanged', { timeout: 3000 }, async t => {
  let rejectRename
  class FailingFs extends NodeFs {
    async rename(source, target) {
      if (rejectRename) {
        const { started, resume } = rejectRename
        rejectRename = undefined
        started.resolve()
        await resume.promise
        throw new Error('Injected disk write failure')
      }
      return super.rename(source, target)
    }
  }
  const directory = await temporaryDirectory(t)
  const { ctx, call, changes } = await settings(t, directory, FailingFs)
  const component = defineComponent({
    Config: Schema.object({ value: Schema.string().required() }),
    apply(ctx, config) {
      const service = { value: config.value }
      ctx.provide('test:value', service)
      ctx.on('internal/update', next => { service.value = next.value })
    },
  })
  await ctx.use(ConfigTreeServer, {
    initial: [{ id: 'plugin', name: 'test:plugin', config: { value: 'old' } }],
    plugins: { 'test:plugin': { label: 'Plugin', component } },
  })
  const entry = () => call('snapshot').entries[0]
  await until(() => changes.some(snapshot => snapshot.entries[0]?.state === 'active'), t.signal)
  const original = entry()
  const path = join(directory, 'satori.yml')
  const disk = await readFile(path, 'utf8')
  const write = rejectRename = { started: Promise.withResolvers(), resume: Promise.withResolvers() }
  const saving = call('update', {
    id: 'plugin', config: { value: 'new' }, disabled: true, isolate: { 'test:value': true },
  })
  try {
    await write.started.promise
    assert.equal(ctx.get('test:value')?.value, 'old')
  } finally {
    write.resume.resolve()
  }
  assert.equal((await saving).error.kind, 'save')
  const restored = entry()
  assert.deepEqual([restored.config.value, restored.disabled, restored.isolate['test:value']],
    [original.config.value, original.disabled, original.isolate['test:value']])
  assert.equal(ctx.get('test:value')?.value, 'old')
  assert.equal(await readFile(path, 'utf8'), disk)
  assert.ok(changes.every(({ entries }) => entries[0].config.value === 'old'))
  const retry = await call('update', { id: 'plugin', config: { value: 'new' } })
  assert.equal(retry.ok, true)
  await until(() => ctx.get('test:value')?.value === 'new', t.signal)
  assert.match(await readFile(path, 'utf8'), /value: new/)
})

test('separate config trees resolve the same name independently across disposal', { timeout: 3000 }, async t => {
  const directory = await temporaryDirectory(t)
  const left = await settings(t, directory)
  const right = await settings(t, directory)
  const mount = (app, label, disabled) => app.ctx.use(ConfigTreeServer, {
    path: `${label}.yml`,
    initial: [{ id: 'plugin', name: 'test:plugin', disabled }],
    plugins: {
      'test:plugin': { label, component: ctx => { ctx.provide('test:source', label) } },
      [`test:${label}`]: { label, component() {} },
    },
  })
  const first = mount(left, 'left', true)
  await first
  const second = mount(right, 'right', false)
  await second
  try {
    await until(() => right.ctx.get('test:source') === 'right', t.signal)
    assert.equal((await left.call('update', { id: 'plugin', disabled: false })).ok, true)
    await until(() => left.ctx.get('test:source') === 'left', t.signal)
    assert.equal(left.call('snapshot').catalog.some(plugin => plugin.name === 'test:right'), false)
    assert.equal(right.call('snapshot').catalog.some(plugin => plugin.name === 'test:left'), false)

    await first.dispose()
    assert.equal(left.ctx.get('test:source'), undefined)
    assert.throws(() => left.call('snapshot'))
    assert.equal((await right.call('update', { id: 'plugin', disabled: true })).ok, true)
    assert.equal((await right.call('update', { id: 'plugin', disabled: false })).ok, true)
    await until(() => right.ctx.get('test:source') === 'right', t.signal)
  } finally {
    await first.dispose()
    await second.dispose()
  }
  assert.equal(right.ctx.get('test:source'), undefined)
  assert.throws(() => right.call('snapshot'))
})

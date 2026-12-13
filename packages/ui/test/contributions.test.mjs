import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { Context } from 'cordis'
import { createRenderer, defineComponent, h, nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { PageOutlet, SadSlot, useContext, useNavigation } from '@satoriapp/ui'
import { provideSlotContributions } from '../ui/composables/context.ts'
import { createContributionRegistry } from '../ui/composables/contributions.ts'

function treeNode(type, text = '') {
  return { type, text, parent: undefined, children: [] }
}

function detach(node) {
  if (!node.parent) return
  const siblings = node.parent.children
  siblings.splice(siblings.indexOf(node), 1)
  node.parent = undefined
}

const renderer = createRenderer({
  createElement: type => treeNode(type),
  createText: text => treeNode('#text', text),
  createComment: () => treeNode('#comment'),
  patchProp() {},
  setText(node, text) { node.text = text },
  setElementText(node, text) { node.text = text; node.children.length = 0 },
  parentNode: node => node.parent,
  nextSibling(node) { return node.parent?.children[node.parent.children.indexOf(node) + 1] },
  remove: detach,
  insert(node, parent, anchor) {
    detach(node)
    node.parent = parent
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, node)
  },
})

function rendered(node) {
  return [node.text, ...node.children.flatMap(rendered)].filter(Boolean)
}

test('page routes, slots and components fall back to live contributors in their own scopes', async t => {
  const root = new Context()
  const router = createRouter({ history: createMemoryHistory(), routes: [] })
  const ui = createContributionRegistry(root, router)
  const labels = new WeakMap()
  const Contribution = defineComponent({
    props: { kind: String },
    setup(props) {
      const owner = useContext()
      return () => h('span', `${props.kind ?? 'page'}:${labels.get(owner)}`)
    },
  })
  function plugin(name, order) {
    return root.inject(['page', 'slot', 'components'], ctx => {
      labels.set(ctx, name)
      ctx.page({ path: '/feature', title: name, component: Contribution })
      ctx.slot({ name: 'toolbar', id: 'duplicate', order, component: Contribution })
      ctx.components({ Avatar: Contribution })
    })
  }
  const first = plugin('first', 20)
  await first
  const second = plugin('second', 10)
  await second
  const replacement = root.inject(['components'], ctx => {
    labels.set(ctx, 'override')
    ctx.components({ Avatar: Contribution })
  })
  const home = root.inject(['page'], ctx => {
    labels.set(ctx, 'home')
    ctx.page({ path: '/home', title: 'Home', component: Contribution })
  })
  await Promise.all([replacement, home])
  await router.push('/feature')

  let navigate
  const element = treeNode('root')
  const Consumer = defineComponent({
    setup() {
      navigate = useNavigation()
      return () => h('main', [
        h(PageOutlet),
        h(SadSlot, { name: 'toolbar', kind: 'all' }, { default: () => 'toolbar fallback' }),
        h(SadSlot, { name: 'toolbar', kind: 'one', single: true, match: 'duplicate' }),
        root.components.Avatar ? h(root.components.Avatar, { kind: 'avatar' }) : h('span', 'default avatar'),
      ])
    },
  })
  const app = renderer.createApp(defineComponent({
    setup() {
      ui.providePages()
      provideSlotContributions(ui.slots)
      return () => h(Consumer)
    },
  }))
  app.use(router).mount(element)
  t.after(async () => {
    app.unmount()
    await root.fiber.dispose()
  })
  assert.deepEqual(rendered(element), ['page:first', 'all:second', 'all:first', 'one:second', 'avatar:override'])

  await replacement.dispose()
  await nextTick()
  assert.deepEqual(rendered(element), ['page:first', 'all:second', 'all:first', 'one:second', 'avatar:second'])

  const previous = router.currentRoute.value.name
  await first.dispose()
  await setImmediate()
  assert.notEqual(router.currentRoute.value.name, previous)
  assert.equal(router.currentRoute.value.path, '/feature')
  assert.deepEqual(rendered(element), ['page:second', 'all:second', 'one:second', 'avatar:second'])

  await second.dispose()
  await setImmediate()
  assert.equal(router.resolve('/feature').name, undefined)
  assert.deepEqual(rendered(element), ['page:home', 'toolbar fallback', 'default avatar'])
  navigate('/home', { kind: 'bound' })
  await setImmediate()
  assert.equal(router.currentRoute.value.path, '/home')
  assert.deepEqual(rendered(element), ['bound:home', 'toolbar fallback', 'default avatar'])
})
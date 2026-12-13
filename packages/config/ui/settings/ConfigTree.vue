<script setup lang="ts">
import { usePages } from '@satoriapp/ui'
import { TreeItem, TreeRoot } from 'reka-ui'
import { computed, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { filterEntries } from '../editor.ts'
import { useConfigTree } from '../useConfigEditor.ts'
import PluginDetail from './PluginDetail.vue'

const editor = useConfigTree()
const { rpc, retry, snapshot, snapshotError, mutationError, busy, selectedId, index, mutate, config } = editor
const isolate = editor.drafts('isolate')
const pages = usePages()
const hasNetwork = computed(() => pages.value.some(page => page.id === 'network'))
const expanded = ref<string[]>([])
const searchExpanded = ref<string[]>([])
const search = ref('')
const picker = shallowRef<{ parent?: string }>()
const catalogPanel = useTemplateRef<HTMLElement>('catalog')
const query = computed(() => search.value.trim().toLowerCase())
const visible = computed(() => query.value ? filterEntries(index.value.children, query.value) : index.value.children)
const treeExpansion = computed({
  get: () => query.value ? searchExpanded.value : expanded.value,
  set: value => { if (query.value) searchExpanded.value = value; else expanded.value = value },
})
watch(query, () => { searchExpanded.value = [...visible.value.keys()].filter(key => key !== null) })
const selected = computed(() => index.value.byId.get(selectedId.value) ?? index.value.children.get(null)?.[0])
const catalog = computed(() => snapshot.value?.catalog.filter(plugin => !plugin.adapter && plugin.name !== '@cordisjs/group') ?? [])
const pickerGroup = computed(() => picker.value?.parent ? index.value.byId.get(picker.value.parent) : undefined)
watch(picker, value => { if (value) catalogPanel.value?.focus() }, { flush: 'post' })

function create(name: string, isGroup = false, parent?: string) {
  // For local creation, supply the ID so another client's edits cannot change the selection.
  const id = `${isGroup ? 'group' : 'plugin'}-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`
  return mutate(undefined, () => rpc.call('config.create', { name, id, parent, disabled: !isGroup }), () => {
    picker.value = undefined
    search.value = ''
    if (parent) {
      const { byId } = index.value
      const groups = new Set(expanded.value)
      for (let ancestor: string | null | undefined = parent; ancestor; ancestor = byId.get(ancestor)?.parent) groups.add(ancestor)
      expanded.value = [...groups]
    }
    selectedId.value = id
  })
}
</script>

<template>
  <div v-if="snapshot && !snapshotError" class="config-editor">
    <aside class="master-pane" aria-label="Plugin configuration tree">
      <header class="master-header">
        <h3>Config tree</h3>
        <input v-model="search" class="fluent-input" type="search" aria-label="Search plugins" placeholder="Search plugins">
        <div class="toolbar">
          <button type="button" class="fluent-button fluent-button--brand" :disabled="busy" :aria-expanded="!!picker" @click="picker = {}">Add Plugin</button>
          <button type="button" class="fluent-button" :disabled="busy" @click="create('@cordisjs/group', true)">Add Group</button>
        </div>
        <section v-if="picker" ref="catalog" class="catalog" aria-label="Plugin catalog" tabindex="-1">
          <div class="catalog-header">
            <strong>{{ pickerGroup ? `Add to ${pickerGroup.label ?? pickerGroup.name}` : 'Plugin catalog' }}</strong>
            <button type="button" class="fluent-button" :disabled="busy" @click="picker = undefined">Cancel</button>
          </div>
          <p v-if="!catalog.length" class="fluent-caption">No plugins are available to add.</p>
          <ul v-else class="catalog-list">
            <li v-for="plugin in catalog" :key="plugin.name">
              <button type="button" class="catalog-option" :disabled="busy" @click="create(plugin.name, plugin.isGroup, picker?.parent)">
                <strong>{{ plugin.label ?? plugin.name }}</strong>
                <code v-if="plugin.label && plugin.label !== plugin.name">{{ plugin.name }}</code>
                <span class="fluent-caption">{{ plugin.isGroup ? 'Plugin group' : plugin.provides.length ? `Provides ${plugin.provides.join(', ')}` : 'No provided services' }}</span>
              </button>
            </li>
          </ul>
        </section>
        <p v-if="mutationError && !mutationError.id" class="fluent-alert" role="alert">{{ mutationError.message }}</p>
      </header>
      <TreeRoot
        v-if="visible.get(null)?.length" v-slot="{ flattenItems }" v-model:expanded="treeExpansion"
        class="tree-list" aria-label="Configured plugins" :items="visible.get(null)"
        selection-behavior="replace"
        :get-key="entry => entry.id" :get-children="entry => visible.get(entry.id)"
        :model-value="selected" @update:model-value="selectedId = $event.id"
      >
        <TreeItem
          v-for="item in flattenItems" :key="item._id" v-slot="{ isExpanded }"
          v-bind="item.bind" class="tree-row" :class="{ 'tree-group': item.value.isGroup }"
          :style="{ '--tree-level': item.level - 1 }"
        >
          <span class="tree-chevron" aria-hidden="true">{{ item.hasChildren ? isExpanded ? '▾' : '▸' : '' }}</span>
          <span class="status-dot" :data-state="item.value.state" aria-hidden="true" />
          <span class="tree-text">
            <span class="tree-label">{{ item.value.label ?? item.value.name }}</span>
            <code class="fluent-caption tree-id">{{ item.value.id }}</code>
          </span>
          <span v-if="item.value.adapter && hasNetwork" class="fluent-caption">Network</span>
          <span class="fluent-visually-hidden">{{ item.value.state }}</span>
          <span v-if="config.dirty.value.has(item.value.id) || isolate.dirty.value.has(item.value.id)" class="dirty-dot" title="Unsaved changes">
            <span class="fluent-visually-hidden">Unsaved changes</span>
          </span>
        </TreeItem>
      </TreeRoot>
      <p v-else class="tree-empty fluent-caption">{{ query ? 'No matching entries.' : 'No plugins or groups yet.' }}</p>
    </aside>
    <article v-if="selected?.adapter" class="adapter-notice" :aria-label="`${selected.label ?? selected.name} connection details`">
      <h3>{{ selected.label ?? selected.name }}</h3>
      <p class="fluent-caption"><code>{{ selected.id }}</code><span aria-hidden="true"> · </span><code>{{ selected.name }}</code></p>
      <p>{{ hasNetwork ? 'Configure this connection in Network.' : 'Network is unavailable.' }}</p>
    </article>
    <PluginDetail v-else-if="selected" :key="`${selected.id}/${selected.name}`" :entry="selected" :editor="editor"
      :services="snapshot.services" :isolate="isolate.values.get(selected.id) ?? selected.isolate"
      :dirty-isolate="isolate.dirty.value.has(selected.id)" :child-count="index.children.get(selected.id)?.length ?? 0"
      @add-plugin="parent => picker = { parent }" @update:isolate="isolate.update" @save-isolate="isolate.save" @discard-isolate="isolate.discard" />
    <p v-else class="fluent-caption detail-empty">Select a plugin or group to inspect it.</p>
  </div>
  <div v-else-if="snapshotError" class="snapshot-message">
    <h3>Plugin management unavailable</h3>
    <p class="fluent-alert" role="alert">{{ snapshotError }}</p>
    <button type="button" class="fluent-button" :disabled="busy" @click="retry">Retry</button>
  </div>
  <p v-else class="snapshot-message fluent-caption" role="status">Loading plugins…</p>
</template>

<style scoped src="../editor.css"></style>
<style scoped>
.adapter-notice { min-width: 0; min-height: 0; overflow: auto; padding: 16px 18px; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusLarge); background: var(--colorNeutralBackground2); }
.adapter-notice h3 { margin: 0; font-size: var(--fontSizeBase500); line-height: var(--lineHeightBase500); overflow-wrap: anywhere; }
.adapter-notice p { overflow-wrap: anywhere; }
</style>

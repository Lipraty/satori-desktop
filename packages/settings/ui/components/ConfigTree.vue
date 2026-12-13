<script setup lang="ts">
import { TreeItem, TreeRoot } from 'reka-ui'
import { computed, ref, shallowReactive, shallowRef, useTemplateRef, watch } from 'vue'
import { configTreeActions, emptyConfig, filterEntries, indexEntries, sameDraft, useConfigEditor, type IsolateDraft } from '@satoriapp/config/editor'
import { useContext, useRpc } from '@satoriapp/ui'
import PluginDetail from './PluginDetail.vue'

const ctx = useContext()
const source = configTreeActions(() => ctx.rpc)
const revision = ref(0)
const feed = useRpc(() => {
  revision.value
  return ctx.rpc.call('config.snapshot', { watch: true })
})
const { snapshot, snapshotError, mutationError, busy, selectedId, configDrafts, index, dirtyConfig,
  mutate, clearError, toggle, remove, updateConfig, discardConfig, saveConfig } = useConfigEditor(source, feed)
const expanded = ref<string[]>([])
const searchExpanded = ref<string[]>([])
const search = ref('')
const picker = shallowRef<{ parent?: string }>()
const isolateDrafts = shallowReactive(new Map<string, IsolateDraft>())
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
const dirtyIsolate = computed(() => {
  const ids = new Set<string>()
  for (const [id, isolate] of isolateDrafts)
    if (!sameDraft(isolate, index.value.byId.get(id)?.isolate ?? emptyConfig)) ids.add(id)
  return ids
})

let currentEntries = index.value.byId
watch(index, ({ byId }) => {
  if (!snapshot.value) return
  for (const id of isolateDrafts.keys()) {
    const entry = byId.get(id)
    if (!entry || entry.name !== currentEntries.get(id)?.name) isolateDrafts.delete(id)
  }
  currentEntries = byId
}, { flush: 'sync' })

function create(name: string, isGroup = false, parent?: string) {
  // For local creation, supply the ID so another client's edits cannot change the selection.
  const id = `${isGroup ? 'group' : 'plugin'}-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`
  return mutate(undefined, () => source.create({ name, id, parent, disabled: !isGroup }), next => {
    picker.value = undefined
    search.value = ''
    if (parent) {
      const { byId } = indexEntries(next.entries)
      const groups = new Set(expanded.value)
      for (let ancestor: string | null | undefined = parent; ancestor; ancestor = byId.get(ancestor)?.parent) groups.add(ancestor)
      expanded.value = [...groups]
    }
    selectedId.value = id
  })
}

function reload(id: string) {
  void mutate(id, () => source.reload(id))
}

function saveIsolate(id: string) {
  const isolate = isolateDrafts.get(id)
  if (isolate && dirtyIsolate.value.has(id)) void mutate(id, () => source.update({ id, isolate }), () => isolateDrafts.delete(id))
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
          <span v-if="item.value.adapter" class="fluent-caption">Network</span>
          <span class="fluent-visually-hidden">{{ item.value.state }}</span>
          <span v-if="dirtyConfig.has(item.value.id) || dirtyIsolate.has(item.value.id)" class="dirty-dot" title="Unsaved changes">
            <span class="fluent-visually-hidden">Unsaved changes</span>
          </span>
        </TreeItem>
      </TreeRoot>
      <p v-else class="tree-empty fluent-caption">{{ query ? 'No matching entries.' : 'No plugins or groups yet.' }}</p>
    </aside>
    <article v-if="selected?.adapter" class="adapter-notice" :aria-label="`${selected.label ?? selected.name} connection details`">
      <h3>{{ selected.label ?? selected.name }}</h3>
      <p class="fluent-caption"><code>{{ selected.id }}</code><span aria-hidden="true"> · </span><code>{{ selected.name }}</code></p>
      <p>Configure this connection in Network.</p>
    </article>
    <PluginDetail
      v-else-if="selected" :key="`${selected.id}/${selected.name}`" :entry="selected" :services="snapshot.services" :busy="busy"
      :child-count="index.children.get(selected.id)?.length ?? 0"
      :config="configDrafts.get(selected.id) ?? selected.config ?? emptyConfig"
      :isolate="isolateDrafts.get(selected.id) ?? selected.isolate"
      :dirty-config="dirtyConfig.has(selected.id)" :dirty-isolate="dirtyIsolate.has(selected.id)"
      :mutation-error="mutationError?.id === selected.id ? mutationError?.message : undefined"
      @toggle="toggle"
      @reload="reload"
      @remove="remove"
      @add-plugin="parent => picker = { parent }"
      @update:config="updateConfig"
      @update:isolate="(id, value) => { isolateDrafts.set(id, value); clearError(id) }"
      @save-config="saveConfig"
      @save-isolate="saveIsolate"
      @discard-config="discardConfig"
      @discard-isolate="id => { isolateDrafts.delete(id); clearError(id) }"
    />
    <p v-else class="fluent-caption detail-empty">Select a plugin or group to inspect it.</p>
  </div>
  <div v-else-if="snapshotError" class="snapshot-message">
    <h3>Plugin management unavailable</h3>
    <p class="fluent-alert" role="alert">{{ snapshotError }}</p>
    <button type="button" class="fluent-button" :disabled="busy" @click="revision++">Retry</button>
  </div>
  <p v-else class="snapshot-message fluent-caption" role="status">Loading plugins…</p>
</template>

<style scoped src="@satoriapp/config/editor.css"></style>
<style scoped>
.adapter-notice { min-width: 0; min-height: 0; overflow: auto; padding: 16px 18px; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusLarge); background: var(--colorNeutralBackground2); }
.adapter-notice h3 { margin: 0; font-size: var(--fontSizeBase500); line-height: var(--lineHeightBase500); overflow-wrap: anywhere; }
.adapter-notice p { overflow-wrap: anywhere; }
</style>

<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useRpc } from '@satoriapp/ui'
import type { CatalogPlugin } from '../../shared/protocol.ts'
import { useConfigTree } from '../useConfigEditor.ts'
import EntryDetail from '../components/EntryDetail.vue'
import NetworkAccounts from './NetworkAccounts.vue'

const editor = useConfigTree()
const { rpc, retry, snapshot, snapshotError, mutationError, busy, selectedId, mutate, config: { dirty } } = editor
const { value: accounts, status } = useRpc(() => rpc.call('adapter.logins', { watch: true }))
const adapters = computed(() => snapshot.value?.entries.filter(entry => entry.adapter) ?? [])
const selected = computed(() => adapters.value.find(entry => entry.id === selectedId.value) ?? adapters.value[0])
const logins = computed(() => accounts.value?.filter(login => login.adapter_id === selected.value?.id))
const catalog = computed(() => snapshot.value?.catalog.filter(plugin => plugin.adapter) ?? [])
const picker = ref(false)
const catalogPanel = useTemplateRef<HTMLElement>('catalog')
watch(picker, value => { if (value) catalogPanel.value?.focus() }, { flush: 'post' })
function add(plugin: CatalogPlugin) {
  const id = 'plugin-' + crypto.getRandomValues(new Uint32Array(2)).join('-')
  return mutate(undefined, () => rpc.call('config.create', { name: plugin.name, id, disabled: true }), () => {
    picker.value = false
    selectedId.value = id
  })
}
</script>

<template>
  <div v-if="snapshot && !snapshotError" class="config-editor">
    <aside class="master-pane" aria-label="Connections">
      <header class="master-header master-header--network">
        <h3>Connections</h3>
        <div class="toolbar">
          <button v-if="catalog.length" type="button" class="fluent-button network-add" :disabled="busy" :aria-expanded="picker" @click="picker = true">Add connection</button>
        </div>
        <section v-if="picker" ref="catalog" class="catalog" aria-label="Connection catalog" tabindex="-1">
          <div class="catalog-header">
            <strong>Add connection</strong>
            <button type="button" class="fluent-button" :disabled="busy" @click="picker = false">Cancel</button>
          </div>
          <ul class="catalog-list">
            <li v-for="plugin in catalog" :key="plugin.name">
              <button type="button" class="catalog-option" :disabled="busy" @click="add(plugin)">
                <strong>{{ plugin.label ?? plugin.name }}</strong>
                <code v-if="plugin.label && plugin.label !== plugin.name">{{ plugin.name }}</code>
              </button>
            </li>
          </ul>
        </section>
        <p v-if="mutationError && !mutationError.id" class="fluent-alert" role="alert">{{ mutationError.message }}</p>
      </header>
      <ul v-if="adapters.length" class="tree-list" aria-label="Configured connections">
        <li v-for="entry in adapters" :key="entry.id">
          <button
            type="button" class="tree-row adapter-row" :aria-current="selected?.id === entry.id ? 'true' : undefined"
            @click="selectedId = entry.id"
          >
            <span class="status-dot" :data-state="entry.state" aria-hidden="true" />
            <span class="tree-text">
              <span class="tree-label">{{ entry.label ?? entry.name }}</span>
              <code class="fluent-caption tree-id">{{ entry.id }}</code>
            </span>
            <span class="fluent-visually-hidden">{{ entry.state }}</span>
            <span v-if="dirty.has(entry.id)" class="dirty-dot" title="Unsaved changes">
              <span class="fluent-visually-hidden">Unsaved changes</span>
            </span>
          </button>
        </li>
      </ul>
      <p v-else class="tree-empty fluent-caption">No connections yet.</p>
    </aside>
    <EntryDetail v-if="selected" :key="`${selected.id}/${selected.name}`" :entry="selected" :editor="editor" overview="Account">
      <NetworkAccounts :logins="logins" :loading="status === 'pending'" />
      <sad-slot v-if="logins?.length" name="network-account" :match="selected.name" single :logins="logins" class="account-contribution" />
    </EntryDetail>
    <p v-else class="fluent-caption detail-empty">Select a connection to inspect it.</p>
  </div>
  <div v-else-if="snapshotError" class="snapshot-message">
    <p role="alert">{{ snapshotError }}</p>
    <button type="button" class="fluent-button" :disabled="busy" @click="retry">Retry</button>
  </div>
  <p v-else class="snapshot-message fluent-caption" role="status">Loading connections…</p>
</template>

<style scoped src="../editor.css"></style>
<style scoped>
.account-contribution { margin-block-start: 16px; }
.master-header--network { grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
.master-header--network .toolbar { justify-self: end; padding-inline-start: 8px; border-inline-start: 1px solid var(--colorNeutralStroke2); }
.master-header--network > .catalog, .master-header--network > .fluent-alert { grid-column: 1 / -1; }
.network-add { padding-inline: 8px; border-color: transparent; background: transparent; }
.adapter-row { width: 100%; padding-inline: 8px; border: 0; background: transparent; text-align: start; }
.adapter-row[aria-current="true"] { background: var(--colorBrandBackground2); color: var(--colorBrandForeground1); }
</style>

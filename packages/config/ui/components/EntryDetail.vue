<script setup lang="ts">
import { SwitchRoot, SwitchThumb, TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { computed, ref, watch } from 'vue'
import type { ConfigTreeEntry } from '../../shared/protocol.ts'
import { emptyConfig, pluginTones, schemaHasFields, type ConfigDraft } from '../editor.ts'
import type { useConfigTree } from '../useConfigEditor.ts'
import SchemaForm from './SchemaForm.vue'

const props = defineProps<{
  entry: ConfigTreeEntry
  editor: ReturnType<typeof useConfigTree>
  overview: string
  childCount?: number
}>()
const { busy, mutationError, config, toggle, remove } = props.editor
const title = computed(() => props.entry.label ?? props.entry.name)
const editable = computed(() => schemaHasFields(props.entry.schema))
const dirty = computed(() => config.dirty.value.has(props.entry.id))
const tab = ref<string | number>('overview')
const confirm = ref(false)
watch(editable, available => { if (!available && tab.value === 'configuration') tab.value = 'overview' })
</script>

<template>
  <article class="detail-pane" :aria-label="`${title} details`">
    <header>
      <div class="title-line">
        <h3>{{ title }}</h3>
        <span class="fluent-badge" role="status" :data-tone="pluginTones[entry.state]">{{ entry.state }}</span>
      </div>
      <p class="metadata fluent-caption"><code>{{ entry.id }}</code><span aria-hidden="true">·</span><code>{{ entry.name }}</code></p>
      <div class="actions">
        <SwitchRoot class="fluent-switch" :model-value="!entry.disabled" :disabled="busy || entry.conditional"
          :aria-label="`Enable ${title}`" @update:model-value="toggle(entry.id, $event)"
        ><SwitchThumb class="fluent-switch-thumb" /></SwitchRoot>
        <span>{{ entry.disabled ? 'Disabled' : 'Enabled' }}{{ entry.conditional ? ' by condition' : '' }}</span>
        <slot name="actions" />
        <button type="button" class="fluent-button remove" :disabled="busy" :aria-expanded="confirm" @click="confirm = !confirm">Remove</button>
      </div>
      <div v-if="confirm" class="fluent-alert confirm" role="group" aria-label="Confirm removal">
        <p>Remove <strong>{{ title }}</strong>? {{ childCount ? 'This also removes all entries in the group.' : 'This removes the entry from the configuration.' }}</p>
        <div class="actions">
          <button type="button" class="fluent-button" :disabled="busy" @click="confirm = false">Cancel</button>
          <button type="button" class="fluent-button remove" :disabled="busy" @click="remove(entry.id)">Confirm removal</button>
        </div>
      </div>
    </header>
    <TabsRoot v-model="tab">
      <TabsList class="fluent-tabs" :aria-label="`${title} details`">
        <TabsTrigger class="fluent-tab" value="overview">{{ overview }}</TabsTrigger>
        <TabsTrigger v-if="editable" class="fluent-tab" value="configuration">
          Configuration<span v-if="dirty" class="unsaved" title="Unsaved configuration"><span class="fluent-visually-hidden"> unsaved</span></span>
        </TabsTrigger>
        <slot name="tabs" />
      </TabsList>
      <p v-if="mutationError?.id === entry.id" class="fluent-alert action-error" role="alert">{{ mutationError.message }}</p>
      <TabsContent class="detail-content" value="overview">
        <p v-if="entry.error" class="fluent-alert" role="alert"><strong>Runtime error:</strong> {{ entry.error }}</p>
        <slot />
      </TabsContent>
      <TabsContent v-if="editable" class="detail-content" value="configuration">
        <form @submit.prevent="config.save(entry.id)">
          <SchemaForm :schema="entry.schema" :model-value="config.values.get(entry.id) ?? entry.config ?? emptyConfig" :disabled="busy"
            @update:model-value="config.update(entry.id, $event as ConfigDraft)" />
          <div class="actions form-actions">
            <button type="submit" class="fluent-button fluent-button--brand" :disabled="busy || !dirty">Save</button>
            <button type="button" class="fluent-button" :disabled="busy || !dirty" @click="config.discard(entry.id)">Discard</button>
            <button type="button" class="fluent-button" :disabled="busy" @click="config.update(entry.id, emptyConfig)">Reset</button>
            <span v-if="dirty" class="fluent-caption">Unsaved changes</span>
          </div>
        </form>
      </TabsContent>
      <slot name="panels" />
    </TabsRoot>
  </article>
</template>

<style scoped>
.detail-pane { min-width: 0; min-height: 0; overflow: auto; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusLarge); background: var(--colorNeutralBackground2); }
header { padding: 16px 18px 12px; }
.title-line, .metadata, .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
h3 { margin: 0; font-size: var(--fontSizeBase500); line-height: var(--lineHeightBase500); overflow-wrap: anywhere; }
.metadata { margin: 2px 0 14px; overflow-wrap: anywhere; }
.remove:enabled { color: var(--colorStatusDangerForeground1); }
.confirm { margin-block-start: 10px; }
.confirm p, .detail-content > p { margin: 0 0 8px; }
.fluent-tabs { padding-inline: 12px; }
.detail-content { padding: 16px 18px; }
.action-error { margin: 12px 18px 0; }
.unsaved { width: 6px; height: 6px; border-radius: 50%; background: var(--colorBrandForeground1); }
.form-actions { margin-block-start: 12px; }
</style>

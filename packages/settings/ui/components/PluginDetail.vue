<script setup lang="ts">
import { SwitchRoot, SwitchThumb, TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { computed, ref, watch } from 'vue'
import {
  emptyConfig, pluginTones, SchemaForm, schemaHasFields,
  type ConfigDraft, type ConfigServiceInfo, type ConfigTreeEntry, type IsolateDraft,
} from '@satoriapp/config/editor'
import ConfigServices from './ConfigServices.vue'

const props = defineProps<{
  entry: ConfigTreeEntry
  services: Readonly<Record<string, ConfigServiceInfo>>
  config: Readonly<ConfigDraft>
  isolate: Readonly<IsolateDraft>
  dirtyConfig: boolean
  dirtyIsolate: boolean
  childCount: number
  busy: boolean
  mutationError?: string
}>()
const emit = defineEmits<{
  toggle: [id: string, enabled: boolean]
  reload: [id: string]
  remove: [id: string]
  'add-plugin': [parent: string]
  'update:config': [id: string, config: ConfigDraft]
  'update:isolate': [id: string, isolate: IsolateDraft]
  'save-config': [id: string]
  'save-isolate': [id: string]
  'discard-config': [id: string]
  'discard-isolate': [id: string]
}>()

const title = computed(() => props.entry.label ?? props.entry.name)
const hasConfig = computed(() => schemaHasFields(props.entry.schema))
const tab = ref<string | number>('overview')
const confirmRemove = ref(false)
const newService = ref('')
const newRealm = ref('')
const duplicateService = computed(() => Object.hasOwn(props.isolate, newService.value))
watch(hasConfig, (available) => { if (!available && tab.value === 'configuration') tab.value = 'overview' })

function addIsolation() {
  const service = newService.value
  if (!service || duplicateService.value || props.busy) return
  emit('update:isolate', props.entry.id, { ...props.isolate, [service]: newRealm.value || true })
  newService.value = ''
  newRealm.value = ''
}

function removeIsolation(name: string) {
  const { [name]: removed, ...remaining } = props.isolate
  emit('update:isolate', props.entry.id, remaining)
}
</script>

<template>
  <article class="detail-pane" :aria-label="`${title} details`">
    <header class="detail-header">
      <div class="title-line">
        <h3>{{ title }}</h3>
        <span class="fluent-badge" role="status" :data-tone="pluginTones[entry.state]">{{ entry.state }}</span>
      </div>
      <p class="metadata fluent-caption"><code>{{ entry.id }}</code><span aria-hidden="true">·</span><code>{{ entry.name }}</code></p>
      <div class="actions">
        <div class="enable-control">
          <SwitchRoot
            class="fluent-switch" :model-value="!entry.disabled" :disabled="busy" :aria-label="`Enable ${title}`"
            @update:model-value="emit('toggle', entry.id, $event)"
          ><SwitchThumb class="fluent-switch-thumb" /></SwitchRoot>
          <span>{{ entry.disabled ? 'Disabled' : 'Enabled' }}</span>
        </div>
        <button type="button" class="fluent-button" :disabled="busy || entry.disabled || entry.state === 'stopped'" @click="emit('reload', entry.id)">Reload</button>
        <button type="button" class="fluent-button remove-button" :disabled="busy" :aria-expanded="confirmRemove" @click="confirmRemove = !confirmRemove">Remove</button>
      </div>
      <div v-if="confirmRemove" class="fluent-alert confirm" role="group" aria-label="Confirm removal">
        <p>Remove <strong>{{ title }}</strong>? {{ entry.isGroup && childCount ? `This also removes its ${childCount} direct ${childCount === 1 ? 'entry' : 'entries'} and any nested entries.` : 'This removes the entry from the configuration.' }}</p>
        <div class="actions">
          <button type="button" class="fluent-button" :disabled="busy" @click="confirmRemove = false">Cancel</button>
          <button type="button" class="fluent-button remove-button" :disabled="busy" @click="emit('remove', entry.id)">Confirm removal</button>
        </div>
      </div>
    </header>

    <TabsRoot v-model="tab" class="detail-tabs">
      <TabsList class="fluent-tabs" aria-label="Plugin details">
        <TabsTrigger class="fluent-tab" value="overview">Overview</TabsTrigger>
        <TabsTrigger v-if="hasConfig" class="fluent-tab" value="configuration">
          Configuration<span v-if="dirtyConfig" class="unsaved" title="Unsaved configuration"><span class="fluent-visually-hidden"> unsaved</span></span>
        </TabsTrigger>
        <TabsTrigger class="fluent-tab" value="services">
          Services<span v-if="dirtyIsolate" class="unsaved" title="Unsaved isolation changes"><span class="fluent-visually-hidden"> unsaved</span></span>
        </TabsTrigger>
      </TabsList>
      <p v-if="mutationError" class="fluent-alert action-error" role="alert">{{ mutationError }}</p>
      <TabsContent class="detail-content" value="overview">
        <p v-if="entry.error" class="fluent-alert" role="alert"><strong>Runtime error:</strong> {{ entry.error }}</p>
        <div v-if="entry.isGroup" class="group-summary">
          <p>{{ childCount }} {{ childCount === 1 ? 'direct entry' : 'direct entries' }}</p>
          <button type="button" class="fluent-button" :disabled="busy" @click="emit('add-plugin', entry.id)">Add Plugin to Group</button>
        </div>
        <section>
          <h4>Dependencies</h4>
          <p v-if="!entry.disabled && entry.inject.missing.length" class="waiting" role="status">Waiting for {{ entry.inject.missing.join(', ') }}</p>
          <ConfigServices :services="entry.inject.services" empty="No service dependencies." />
        </section>
        <section>
          <h4>Provided services</h4>
          <p v-if="entry.provides.includes('im')" class="fluent-caption">
            Use one IM provider in this scope. To switch between local IM and a SAP server, configure the new provider, disable the current one, then enable the new one.
          </p>
          <ul v-if="entry.provides.length" class="provides">
            <li v-for="service in entry.provides" :key="service"><code>{{ service }}</code></li>
          </ul>
          <p v-else class="fluent-caption">Does not provide services.</p>
        </section>
      </TabsContent>

      <TabsContent v-if="hasConfig" class="detail-content" value="configuration">
        <form @submit.prevent="emit('save-config', entry.id)">
          <SchemaForm
            :schema="entry.schema" :model-value="config" :disabled="busy"
            @update:model-value="emit('update:config', entry.id, $event as ConfigDraft)"
          />
          <div class="actions form-actions">
            <button type="submit" class="fluent-button fluent-button--brand" :disabled="busy || !dirtyConfig">Save</button>
            <button type="button" class="fluent-button" :disabled="busy || !dirtyConfig" @click="emit('discard-config', entry.id)">Discard</button>
            <button type="button" class="fluent-button" :disabled="busy" @click="emit('update:config', entry.id, emptyConfig)">Reset</button>
            <span v-if="dirtyConfig" class="fluent-caption">Unsaved changes</span>
          </div>
        </form>
      </TabsContent>

      <TabsContent class="detail-content" value="services">
        <section>
          <h4>Service isolation</h4>
          <p class="fluent-caption">Isolate a service locally, or enter a realm to share its isolation with other entries in that realm.</p>
          <ul v-if="Object.keys(isolate).length" class="isolate-list">
            <li v-for="(realm, name) in isolate" :key="name" class="isolate-row">
              <code>{{ name }}</code>
              <input
                class="fluent-input" type="text" :aria-label="`Realm for ${name}`" :placeholder="realm === false ? 'Not isolated' : 'Local isolation'"
                :value="typeof realm === 'string' ? realm : ''" :disabled="busy"
                @input="emit('update:isolate', entry.id, { ...isolate, [name]: ($event.target as HTMLInputElement).value || true })"
              >
              <button type="button" class="fluent-button" :disabled="busy" :aria-label="`Remove isolation for ${name}`" @click="removeIsolation(name)">Remove</button>
            </li>
          </ul>
          <p v-else class="fluent-caption">No service isolation configured.</p>
          <form class="isolate-add" @submit.prevent="addIsolation">
            <label>Service name <input v-model.trim="newService" class="fluent-input" :disabled="busy" :aria-invalid="duplicateService || undefined" required></label>
            <label>Realm (optional) <input v-model.trim="newRealm" class="fluent-input" :disabled="busy" placeholder="Local isolation"></label>
            <button type="submit" class="fluent-button" :disabled="busy || !newService || duplicateService">Add isolation</button>
          </form>
          <p v-if="duplicateService" class="fluent-caption" role="status">This service already has an isolation entry.</p>
          <div class="actions form-actions">
            <button type="button" class="fluent-button fluent-button--brand" :disabled="busy || !dirtyIsolate" @click="emit('save-isolate', entry.id)">Save</button>
            <button type="button" class="fluent-button" :disabled="busy || !dirtyIsolate" @click="emit('discard-isolate', entry.id)">Discard</button>
            <span v-if="dirtyIsolate" class="fluent-caption">Unsaved changes</span>
          </div>
        </section>
        <section>
          <h4>Global services</h4>
          <ConfigServices :services="services" empty="No services reported by this server." />
        </section>
      </TabsContent>
    </TabsRoot>
  </article>
</template>

<style scoped>
.detail-pane { min-width: 0; min-height: 0; overflow: auto; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusLarge); background: var(--colorNeutralBackground2); }
.detail-header { padding: 16px 18px 12px; }
.title-line, .metadata, .actions, .enable-control, .group-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.title-line { gap: 10px; }
.title-line h3 { margin: 0; font-size: var(--fontSizeBase500); line-height: var(--lineHeightBase500); overflow-wrap: anywhere; }
.metadata { margin: 2px 0 14px; overflow-wrap: anywhere; }
.enable-control { margin-inline-end: 6px; }
.remove-button:enabled { color: var(--colorStatusDangerForeground1); }
.confirm { margin-block-start: 10px; }
.confirm p { margin: 0 0 8px; }
.detail-tabs .fluent-tabs { padding-inline: 12px; }
.detail-content { padding: 16px 18px; }
.detail-content > :first-child { margin-block-start: 0; }
.detail-content > section + section { margin-block-start: 22px; }
.detail-content h4 { margin: 0 0 8px; font-size: var(--fontSizeBase400); line-height: var(--lineHeightBase400); }
.detail-content p { margin: 0 0 8px; }
.action-error { margin: 12px 18px 0; }
.unsaved { width: 6px; height: 6px; border-radius: 50%; background: var(--colorBrandForeground1); }
.waiting { padding: 8px 12px; border-radius: var(--borderRadiusLarge); background: var(--colorStatusWarningBackground1); color: var(--colorStatusWarningForeground1); }
.group-summary { justify-content: space-between; padding-block-end: 12px; margin-block-end: 16px; border-block-end: 1px solid var(--colorNeutralStroke2); }
.group-summary p { margin: 0; }
.provides, .isolate-list { list-style: none; padding: 0; margin: 0; }
.provides { display: flex; flex-wrap: wrap; gap: 6px; }
.provides li { padding: 2px 8px; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusMedium); }
.form-actions { margin-block-start: 12px; }
.isolate-row, .isolate-add { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)) auto; align-items: end; gap: 8px; margin-block: 8px; }
.isolate-row code { align-self: center; overflow-wrap: anywhere; }
.isolate-add label { display: grid; gap: 4px; }
@media (max-width: 1050px) {
  .isolate-row, .isolate-add { grid-template-columns: minmax(0, 1fr); justify-items: start; }
}
</style>

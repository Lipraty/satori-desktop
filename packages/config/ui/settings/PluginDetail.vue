<script setup lang="ts">
import { TabsContent, TabsTrigger } from 'reka-ui'
import { computed, ref } from 'vue'
import type { ConfigServiceInfo, ConfigTreeEntry } from '../../shared/protocol.ts'
import type { IsolateDraft } from '../editor.ts'
import type { useConfigTree } from '../useConfigEditor.ts'
import EntryDetail from '../components/EntryDetail.vue'
import ConfigServices from './ConfigServices.vue'

const props = defineProps<{
  entry: ConfigTreeEntry
  services: Readonly<Record<string, ConfigServiceInfo>>
  editor: ReturnType<typeof useConfigTree>
  isolate: Readonly<IsolateDraft>
  dirtyIsolate: boolean
  childCount: number
}>()
const emit = defineEmits<{
  'add-plugin': [parent: string]
  'update:isolate': [id: string, isolate: IsolateDraft]
  'save-isolate': [id: string]
  'discard-isolate': [id: string]
}>()

const { busy, rpc, mutate } = props.editor
const newService = ref('')
const newRealm = ref('')
const duplicateService = computed(() => Object.hasOwn(props.isolate, newService.value))

function reload() {
  const { id } = props.entry
  void mutate(id, () => rpc.call('config.reload', { id }))
}

function addIsolation() {
  const service = newService.value
  if (!service || duplicateService.value || busy.value) return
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
  <EntryDetail :entry="entry" :editor="editor" overview="Overview" :child-count="childCount">
    <template #actions>
      <button type="button" class="fluent-button" :disabled="busy || entry.disabled || entry.state === 'stopped'" @click="reload">Reload</button>
    </template>
    <template #tabs>
      <TabsTrigger class="fluent-tab" value="services">
        Services<span v-if="dirtyIsolate" class="unsaved" title="Unsaved isolation changes"><span class="fluent-visually-hidden"> unsaved</span></span>
      </TabsTrigger>
    </template>
    <template #default>
      <div class="overview">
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
      </div>
    </template>
    <template #panels>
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
    </template>
  </EntryDetail>
</template>

<style scoped>
.actions, .group-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.detail-content { padding: 16px 18px; }
section + section { margin-block-start: 22px; }
h4 { margin: 0 0 8px; font-size: var(--fontSizeBase400); line-height: var(--lineHeightBase400); }
p { margin: 0 0 8px; }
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

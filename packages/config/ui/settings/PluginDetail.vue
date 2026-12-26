<script setup lang="ts">
import { Blocks, Box, Info, Minus, Plug, Plus, Puzzle, RotateCcw, Settings2 } from '@lucide/vue'
import { Alert, AlertDescription, Badge, Input, Tabs, TabsContent, TabsList, TabsTrigger } from '@satoriapp/ui'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { ConfigServiceInfo, ConfigTreeEntry } from '../../shared/protocol.ts'
import { emptyConfig, resetConfig, schemaHasFields, type ConfigDraft } from '../editor.ts'
import type { ConfigTree } from '../useConfigEditor.ts'
import IconButton from '../components/IconButton.vue'
import SchemaForm from '../components/SchemaForm.vue'
import ConfigServices from './ConfigServices.vue'

const props = defineProps<{
  entry: ConfigTreeEntry
  services: Readonly<Record<string, ConfigServiceInfo>>
  editor: ConfigTree
}>()
const emit = defineEmits<{
  'add-plugin': [parent: string]
}>()

const { busy, saveError, mutationError, savedId, config, isolate: draft, index } = props.editor
const title = computed(() => props.entry.label ?? props.entry.name)
const editable = computed(() => schemaHasFields(props.entry.schema))
const dirty = computed(() => config.values.has(props.entry.id))
const tab = ref<string | number>(editable.value ? 'configuration' : 'overview')
const isolate = computed(() => draft.values.get(props.entry.id)?.value ?? props.entry.isolate)
const childCount = computed(() => index.value.children.get(props.entry.id)?.length ?? 0)
const serviceList = useTemplateRef('serviceList')
const newService = ref('')
const newRealm = ref('')
const duplicateService = computed(() => Object.hasOwn(isolate.value, newService.value))
watch(editable, available => { if (!available && tab.value === 'configuration') tab.value = 'overview' })

async function addIsolation() {
  const service = newService.value
  if (!service || duplicateService.value || busy.value) return
  draft.update(props.entry, { ...isolate.value, [service]: newRealm.value || true })
  newService.value = ''
  newRealm.value = ''
  await nextTick()
  const row = serviceList.value?.querySelector(`[data-service="${CSS.escape(service)}"]`)
  row?.scrollIntoView({ block: 'nearest' })
  row?.querySelector('input')?.focus({ preventScroll: true })
}

function removeIsolation(name: string) {
  const { [name]: removed, ...remaining } = isolate.value
  draft.update(props.entry, remaining)
}
</script>

<template>
  <article class="content-in @container min-h-0 min-w-0 scroll-pt-16 overflow-auto px-4 max-[760px]:px-2.5" :aria-label="`${title} details`">
    <Tabs v-model="tab" class="gap-0">
      <div class="sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-card py-3 max-[760px]:py-2">
        <div class="flex min-w-0 overflow-x-auto">
          <TabsList :aria-label="`${title} details`" class="@max-[340px]:[&>button]:px-1.5 @max-[340px]:[&>button]:text-xs @max-[280px]:[&>button]:min-w-12">
            <TabsTrigger value="overview" title="Overview">
              <Info aria-hidden="true" class="@min-[280px]:hidden" /><span class="@max-[280px]:sr-only">Overview</span>
            </TabsTrigger>
            <TabsTrigger v-if="editable" value="configuration" title="Configuration">
              <Settings2 aria-hidden="true" class="@min-[280px]:hidden" /><span class="@max-[280px]:sr-only">Configuration</span>
              <span v-if="dirty" class="absolute end-1 top-1 size-1.5 rounded-full bg-primary dark:bg-chart-1" title="Unsaved configuration"><span class="sr-only"> unsaved</span></span>
            </TabsTrigger>
            <TabsTrigger value="services" title="Services">
              <Blocks aria-hidden="true" class="@min-[280px]:hidden" /><span class="@max-[280px]:sr-only">Services</span>
              <span v-if="draft.values.has(entry.id)" class="absolute end-1 top-1 size-1.5 rounded-full bg-primary dark:bg-chart-1" title="Unsaved isolation changes"><span class="sr-only"> unsaved</span></span>
            </TabsTrigger>
          </TabsList>
        </div>
        <IconButton v-if="tab === 'configuration'" label="Reset" hint="Reset non-secret settings. Saved secrets and lists containing them are kept."
          :disabled="busy" @click="config.update(entry, resetConfig(entry))"><RotateCcw /></IconButton>
      </div>
      <Alert v-if="mutationError?.id === entry.id && mutationError.message !== saveError" variant="destructive" class="mt-1">
        <AlertDescription>{{ mutationError.message }}</AlertDescription>
      </Alert>
      <p v-if="savedId === entry.id" role="status" class="mt-2 text-sm text-muted-foreground">
        Declaration saved. See the plugin's runtime status separately.
      </p>
      <Alert v-if="entry.error" variant="destructive" class="mt-2">
        <AlertDescription><strong>Runtime error:</strong> {{ entry.error }}</AlertDescription>
      </Alert>
      <TabsContent class="content-in py-5" value="overview">
        <div class="space-y-5">
          <div v-if="entry.isGroup" class="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <p>{{ childCount }} {{ childCount === 1 ? 'direct entry' : 'direct entries' }}</p>
            <IconButton label="Add Plugin to Group" variant="outline" :disabled="busy || !!saveError" @click="emit('add-plugin', entry.id)"><Plus /></IconButton>
          </div>
          <section>
            <h4><Box aria-hidden="true" />Instance</h4>
            <dl>
              <div class="flex items-center justify-between gap-2 border-b py-2">
                <dt>Plugin</dt>
                <dd class="break-all text-xs"><code>{{ entry.name }}</code></dd>
              </div>
              <div class="flex items-center justify-between gap-2 border-b py-2">
                <dt class="shrink-0">Instance ID</dt>
                <dd class="break-all text-xs"><code>{{ entry.id }}</code></dd>
              </div>
            </dl>
          </section>
          <section>
            <h4><Plug aria-hidden="true" />Dependencies</h4>
            <Alert v-if="!entry.disabled && entry.inject.missing.length" role="status" class="mb-2">
              <AlertDescription>Waiting for {{ entry.inject.missing.join(', ') }}</AlertDescription>
            </Alert>
            <ConfigServices :services="entry.inject.services" empty="No service dependencies." />
          </section>
          <section>
            <h4><Puzzle aria-hidden="true" />Provided services</h4>
            <p v-if="entry.provides.includes('im')" class="mb-2 text-xs text-muted-foreground">
              Use one IM provider in this scope. To switch between local IM and a SAP server, configure the new provider, disable the current one, then enable the new one.
            </p>
            <ul v-if="entry.provides.length" class="flex flex-wrap gap-1.5">
              <li v-for="service in entry.provides" :key="service"><Badge variant="outline"><code>{{ service }}</code></Badge></li>
            </ul>
            <p v-else class="text-xs text-muted-foreground">Does not provide services.</p>
          </section>
        </div>
      </TabsContent>
      <TabsContent v-if="editable" class="content-in pb-4" value="configuration">
        <form :id="`plugin-config-${entry.id}`" class="[--schema-row-padding:1rem]" @submit.prevent="editor.save(entry.id)">
          <SchemaForm :schema="entry.schema" :model-value="config.values.get(entry.id)?.value ?? entry.config ?? emptyConfig" :disabled="busy"
            @update:model-value="config.update(entry, $event as ConfigDraft)" />
        </form>
      </TabsContent>
      <TabsContent class="content-in space-y-5 py-5" value="services">
        <section>
          <h4><Plug aria-hidden="true" />Service isolation</h4>
          <p class="mb-2 text-xs text-muted-foreground">Isolate a service locally, or enter a realm to share its isolation with other entries in that realm.</p>
          <ul v-if="Object.keys(isolate).length" ref="serviceList">
            <li v-for="(realm, name) in isolate" :key="name" :data-service="name" class="my-3 grid scroll-my-2 grid-cols-[repeat(2,minmax(0,1fr))_auto] items-center gap-2 @max-[400px]:grid-cols-[minmax(0,1fr)_auto]">
              <code class="break-all @max-[400px]:col-span-full">{{ name }}</code>
              <Input
                type="text" :aria-label="`Realm for ${name}`" :placeholder="realm === false ? 'Not isolated' : 'Local isolation'"
                :model-value="typeof realm === 'string' ? realm : ''" :disabled="busy"
                @input="draft.update(entry, { ...isolate, [name]: ($event.target as HTMLInputElement).value || true })"
              />
              <IconButton variant="outline" :label="`Remove isolation for ${name}`" :disabled="busy" @click="removeIsolation(name)"><Minus /></IconButton>
            </li>
          </ul>
          <p v-else class="text-xs text-muted-foreground">No service isolation configured.</p>
          <form class="my-3 grid grid-cols-[repeat(2,minmax(0,1fr))_auto] items-end gap-2 @max-[400px]:grid-cols-[minmax(0,1fr)_auto]" @submit.prevent="addIsolation">
            <label class="grid w-full gap-1 @max-[400px]:col-span-full">Service name
              <Input :model-value="newService" :disabled="busy" :aria-invalid="duplicateService || undefined" required
                @update:model-value="newService = String($event).trim()" />
            </label>
            <label class="grid w-full gap-1">Realm (optional)
              <Input :model-value="newRealm" :disabled="busy" placeholder="Local isolation"
                @update:model-value="newRealm = String($event).trim()" />
            </label>
            <IconButton type="submit" label="Add isolation" variant="outline" :disabled="busy || !newService || duplicateService"><Plus /></IconButton>
          </form>
          <p v-if="duplicateService" class="text-xs text-muted-foreground" role="status">This service already has an isolation entry.</p>
        </section>
        <section>
          <h4><Puzzle aria-hidden="true" />Global services</h4>
          <ConfigServices :services="services" empty="No services reported by this server." />
        </section>
      </TabsContent>
    </Tabs>
    <div class="slot-stack mb-4"><sad-slot name="settings.plugin" :plugin-id="entry.id" :plugin="entry.name" /></div>
  </article>
</template>

<style scoped>
h4 { display: flex; align-items: center; gap: .5rem; margin-bottom: .5rem; font-weight: 500; }
h4 svg { width: 1rem; height: 1rem; color: var(--muted-foreground); }
</style>

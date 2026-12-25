<script setup lang="ts">
import { Alert, AlertDescription, Badge, Button, Input, Tabs, TabsContent, TabsList, TabsTrigger } from '@satoriapp/ui'
import { computed, ref, watch } from 'vue'
import type { ConfigServiceInfo, ConfigTreeEntry } from '../../shared/protocol.ts'
import { emptyConfig, resetConfig, schemaHasFields, type ConfigDraft } from '../editor.ts'
import type { ConfigTree } from '../useConfigEditor.ts'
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
const tab = ref<string | number>('overview')
const isolate = computed(() => draft.values.get(props.entry.id)?.value ?? props.entry.isolate)
const childCount = computed(() => index.value.children.get(props.entry.id)?.length ?? 0)
const newService = ref('')
const newRealm = ref('')
const duplicateService = computed(() => Object.hasOwn(isolate.value, newService.value))
watch(editable, available => { if (!available && tab.value === 'configuration') tab.value = 'overview' })

function addIsolation() {
  const service = newService.value
  if (!service || duplicateService.value || busy.value) return
  draft.update(props.entry, { ...isolate.value, [service]: newRealm.value || true })
  newService.value = ''
  newRealm.value = ''
}

function removeIsolation(name: string) {
  const { [name]: removed, ...remaining } = isolate.value
  draft.update(props.entry, remaining)
}
</script>

<template>
  <article class="min-h-0 min-w-0 overflow-auto pt-4" :aria-label="`${title} details`">
    <Tabs v-model="tab">
      <div class="overflow-x-auto px-4">
        <TabsList :aria-label="`${title} details`">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger v-if="editable" value="configuration">
            Configuration<span v-if="dirty" class="size-1.5 rounded-full bg-primary dark:bg-chart-1" title="Unsaved configuration"><span class="sr-only"> unsaved</span></span>
          </TabsTrigger>
          <TabsTrigger value="services">
            Services<span v-if="draft.values.has(entry.id)" class="size-1.5 rounded-full bg-primary dark:bg-chart-1" title="Unsaved isolation changes"><span class="sr-only"> unsaved</span></span>
          </TabsTrigger>
        </TabsList>
      </div>
      <Alert v-if="mutationError?.id === entry.id && mutationError.message !== saveError" variant="destructive" class="mx-4 mt-1 w-auto">
        <AlertDescription>{{ mutationError.message }}</AlertDescription>
      </Alert>
      <p v-if="savedId === entry.id" role="status" class="mx-4 mt-2 text-sm text-muted-foreground">
        Declaration saved. See the plugin's runtime status separately.
      </p>
      <Alert v-if="entry.error" variant="destructive" class="mx-4 mt-2 w-auto">
        <AlertDescription><strong>Runtime error:</strong> {{ entry.error }}</AlertDescription>
      </Alert>
      <TabsContent class="px-4 pb-4 pt-2" value="overview">
        <div class="space-y-5">
          <div v-if="entry.isGroup" class="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <p>{{ childCount }} {{ childCount === 1 ? 'direct entry' : 'direct entries' }}</p>
            <Button type="button" variant="outline" :disabled="busy || !!saveError" @click="emit('add-plugin', entry.id)">Add Plugin to Group</Button>
          </div>
          <section>
            <h4 class="mb-2 font-medium">Dependencies</h4>
            <Alert v-if="!entry.disabled && entry.inject.missing.length" role="status" class="mb-2">
              <AlertDescription>Waiting for {{ entry.inject.missing.join(', ') }}</AlertDescription>
            </Alert>
            <ConfigServices :services="entry.inject.services" empty="No service dependencies." />
          </section>
          <section>
            <h4 class="mb-2 font-medium">Provided services</h4>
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
      <TabsContent v-if="editable" class="px-4 pb-4 pt-2" value="configuration">
        <form :id="`plugin-config-${entry.id}`" @submit.prevent="editor.save(entry.id)">
          <SchemaForm :schema="entry.schema" :model-value="config.values.get(entry.id)?.value ?? entry.config ?? emptyConfig" :disabled="busy"
            @update:model-value="config.update(entry, $event as ConfigDraft)" />
          <Button class="mt-3" type="button" variant="outline" :disabled="busy" @click="config.update(entry, resetConfig(entry))">Reset</Button>
          <p class="mt-1 text-xs text-muted-foreground">Reset non-secret settings. Saved secrets and lists containing them are kept.</p>
        </form>
      </TabsContent>
      <TabsContent class="space-y-5 px-4 pb-4 pt-2" value="services">
        <section>
          <h4 class="mb-2 font-medium">Service isolation</h4>
          <p class="mb-2 text-xs text-muted-foreground">Isolate a service locally, or enter a realm to share its isolation with other entries in that realm.</p>
          <ul v-if="Object.keys(isolate).length">
            <li v-for="(realm, name) in isolate" :key="name" class="my-2 grid grid-cols-[repeat(2,minmax(0,1fr))_auto] items-center gap-2 max-[1050px]:grid-cols-1 max-[1050px]:justify-items-start">
              <code class="break-all">{{ name }}</code>
              <Input
                type="text" :aria-label="`Realm for ${name}`" :placeholder="realm === false ? 'Not isolated' : 'Local isolation'"
                :model-value="typeof realm === 'string' ? realm : ''" :disabled="busy"
                @input="draft.update(entry, { ...isolate, [name]: ($event.target as HTMLInputElement).value || true })"
              />
              <Button type="button" variant="outline" :disabled="busy" :aria-label="`Remove isolation for ${name}`" @click="removeIsolation(name)">Remove</Button>
            </li>
          </ul>
          <p v-else class="text-xs text-muted-foreground">No service isolation configured.</p>
          <form class="my-2 grid grid-cols-[repeat(2,minmax(0,1fr))_auto] items-end gap-2 max-[1050px]:grid-cols-1 max-[1050px]:justify-items-start" @submit.prevent="addIsolation">
            <label class="grid w-full gap-1">Service name
              <Input :model-value="newService" :disabled="busy" :aria-invalid="duplicateService || undefined" required
                @update:model-value="newService = String($event).trim()" />
            </label>
            <label class="grid w-full gap-1">Realm (optional)
              <Input :model-value="newRealm" :disabled="busy" placeholder="Local isolation"
                @update:model-value="newRealm = String($event).trim()" />
            </label>
            <Button type="submit" variant="outline" :disabled="busy || !newService || duplicateService">Add isolation</Button>
          </form>
          <p v-if="duplicateService" class="text-xs text-muted-foreground" role="status">This service already has an isolation entry.</p>
        </section>
        <section>
          <h4 class="mb-2 font-medium">Global services</h4>
          <ConfigServices :services="services" empty="No services reported by this server." />
        </section>
      </TabsContent>
    </Tabs>
  </article>
</template>

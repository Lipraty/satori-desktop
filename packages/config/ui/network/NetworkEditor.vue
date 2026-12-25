<script setup lang="ts">
import { Alert, AlertDescription, Button, Switch } from '@satoriapp/ui'
import { computed, ref } from 'vue'
import type { ConfigTreeEntry, NetworkLogin } from '../../shared/protocol.ts'
import SchemaForm from '../components/SchemaForm.vue'
import { emptyConfig, resetConfig, schemaHasFields, type ConfigDraft } from '../editor.ts'
import type { ConfigTree } from '../useConfigEditor.ts'

const props = defineProps<{
  entry: ConfigTreeEntry
  editor: ConfigTree
  login?: NetworkLogin
  shared?: boolean
}>()
const { busy, saveError, config, discard, mutationError, remove, save, toggle } = props.editor
const editable = computed(() => schemaHasFields(props.entry.schema))
const dirty = computed(() => config.values.has(props.entry.id))
const displayedError = computed(() => {
  const error = mutationError.value
  return error?.id === props.entry.id && error.message !== saveError.value ? error.message : props.entry.error
})
const confirm = ref(false)
</script>

<template>
  <div class="space-y-3 border-t px-3 py-4 text-sm">
    <sad-slot v-if="login" name="network-account" :match="entry.name" single :logins="[login]" />
    <Alert v-if="displayedError" variant="destructive">
      <AlertDescription>{{ displayedError }}</AlertDescription>
    </Alert>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0">
        <p v-if="login" class="truncate font-medium">{{ entry.label ?? entry.name }}</p>
        <p class="break-all font-mono text-xs text-muted-foreground">{{ entry.id }} · {{ entry.state }}</p>
      </div>
      <label class="flex items-center gap-2">
        {{ entry.disabled ? 'Disabled' : 'Enabled' }}{{ entry.conditional ? ' by condition' : '' }}
        <Switch :model-value="!entry.disabled" :disabled="busy || dirty || !!saveError || entry.conditional" :aria-label="`Enable ${entry.label ?? entry.name}`" @update:model-value="toggle(entry, $event)" />
      </label>
    </div>
    <p v-if="shared" class="text-xs text-muted-foreground">Shared network. Changes, including disabling or removing it, affect all accounts on this network.</p>
    <form @submit.prevent="save(entry.id)">
      <SchemaForm v-if="editable" :schema="entry.schema" :model-value="config.values.get(entry.id)?.value ?? entry.config ?? emptyConfig" :disabled="busy"
        @update:model-value="config.update(entry, $event as ConfigDraft)" />
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="destructive" class="mr-auto" :disabled="busy || !!saveError" :aria-expanded="confirm" @click="confirm = !confirm">Remove network</Button>
        <Button v-if="editable" type="button" size="sm" variant="ghost" :disabled="busy" @click="config.update(entry, resetConfig(entry))">Reset</Button>
        <Button v-if="editable || dirty" type="button" size="sm" variant="outline" :disabled="busy || !dirty" @click="discard(entry.id)">Cancel</Button>
        <Button v-if="editable" type="submit" size="sm" :disabled="busy || !!saveError || !dirty">Save</Button>
      </div>
      <p v-if="editable" class="mt-1 text-xs text-muted-foreground">Reset non-secret settings. Saved secrets and lists containing them are kept.</p>
    </form>
    <Alert v-if="confirm" role="group" aria-label="Confirm removal">
      <AlertDescription>Remove {{ entry.label ?? entry.name }} ({{ entry.id }})? This removes its configuration and disconnects all its accounts. Their Login bindings and conversation history are retained.</AlertDescription>
      <div class="mt-2 flex gap-2">
        <Button type="button" variant="outline" @click="confirm = false">Cancel</Button>
        <Button type="button" variant="destructive" :disabled="busy || !!saveError" @click="remove(entry.id)">Confirm removal</Button>
      </div>
    </Alert>
  </div>
</template>

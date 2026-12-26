<script setup lang="ts">
import { Check, RotateCcw, Trash2, X } from '@lucide/vue'
import { Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Switch } from '@satoriapp/ui'
import { DialogTrigger, TooltipProvider } from 'reka-ui'
import { computed, ref } from 'vue'
import type { ConfigTreeEntry, NetworkLogin } from '../../shared/protocol.ts'
import IconButton from '../components/IconButton.vue'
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
  <div class="grid grid-cols-1 gap-2 border-t px-3 pt-3 pb-2 text-sm">
    <div v-if="login" class="slot-stack max-h-[60vh]">
      <sad-slot name="network-account" :match="entry.name" single :logins="[login]" />
    </div>
    <Alert v-if="displayedError" variant="destructive">
      <AlertDescription>{{ displayedError }}</AlertDescription>
    </Alert>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0">
        <p v-if="login" class="truncate font-medium">{{ entry.label ?? entry.name }}</p>
        <p class="break-all font-mono text-xs text-muted-foreground">{{ entry.id }} · {{ entry.state }}</p>
      </div>
      <label class="flex items-center gap-2">
        <span v-if="entry.conditional" class="text-xs text-muted-foreground">Controlled by condition</span>
        <Switch :model-value="!entry.disabled" :disabled="busy || dirty || !!saveError || entry.conditional" :aria-label="`Enable ${entry.label ?? entry.name}`"
          :title="entry.disabled ? 'Disabled' : 'Enabled'" @update:model-value="toggle(entry, $event)" />
      </label>
    </div>
    <p v-if="shared" class="text-xs text-muted-foreground">Shared network. Changes, including disabling or removing it, affect all accounts on this network.</p>
    <TooltipProvider :delay-duration="350" ignore-non-keyboard-focus>
      <form @submit.prevent="save(entry.id)">
        <SchemaForm v-if="editable" :schema="entry.schema" :model-value="config.values.get(entry.id)?.value ?? entry.config ?? emptyConfig" :disabled="busy"
          @update:model-value="config.update(entry, $event as ConfigDraft)" />
        <div class="flex flex-wrap items-center gap-1" :class="{ 'border-t pt-2': editable }">
          <Dialog v-model:open="confirm">
            <DialogTrigger as-child>
              <IconButton label="Remove network" variant="destructive" class="mr-auto" :disabled="busy || !!saveError"><Trash2 /></IconButton>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle class="pr-8 leading-snug">Remove {{ entry.label ?? entry.name }} ({{ entry.id }})?</DialogTitle>
                <DialogDescription>This removes its configuration and disconnects all its accounts. Their Login bindings and conversation history are retained.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button type="button" variant="outline" @click="confirm = false">Cancel</Button>
                <Button type="button" variant="destructive" :disabled="busy || !!saveError" @click="confirm = false; remove(entry.id)">Confirm removal</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <IconButton v-if="editable" label="Reset" hint="Reset non-secret settings. Saved secrets and lists containing them are kept."
            :disabled="busy" @click="config.update(entry, resetConfig(entry))"><RotateCcw /></IconButton>
          <IconButton v-if="editable || dirty" label="Cancel" :disabled="busy || !dirty" @click="discard(entry.id)"><X /></IconButton>
          <IconButton v-if="editable" type="submit" label="Save" variant="default" :disabled="busy || !!saveError || !dirty"><Check /></IconButton>
        </div>
      </form>
    </TooltipProvider>
    <div class="slot-stack"><sad-slot name="network.adapter" :adapter-id="entry.id" :adapter="entry.name" /></div>
  </div>
</template>

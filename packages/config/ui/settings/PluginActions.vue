<script setup lang="ts">
import { Check, Ellipsis, RotateCw, Trash2, X } from '@lucide/vue'
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Switch } from '@satoriapp/ui'
import { TooltipProvider } from 'reka-ui'
import { computed, ref } from 'vue'
import type { ConfigTreeEntry } from '../../shared/protocol.ts'
import type { ConfigTree } from '../useConfigEditor.ts'
import IconButton from '../components/IconButton.vue'
import StatusDot from './StatusDot.vue'

const props = defineProps<{ entry: ConfigTreeEntry, editor: ConfigTree }>()
const { busy, saveError, config, isolate, toggle, save, discard, remove, mutate, rpc, index } = props.editor
const dirty = computed(() => config.values.has(props.entry.id) || isolate.values.has(props.entry.id))
const confirm = ref(false)
const actionsButton = ref<InstanceType<typeof Button>>()

function reload() {
  const { id } = props.entry
  void mutate(id, () => rpc.call('config.reload', { id }))
}
</script>

<template>
  <div class="ml-auto flex shrink-0 items-center gap-2 max-sm:gap-1">
    <span role="status" class="flex items-center gap-1.5 text-xs text-muted-foreground" :title="entry.state">
      <StatusDot :state="entry.state" />
      <span class="capitalize max-md:sr-only">{{ entry.state }}</span>
    </span>
    <template v-if="!entry.adapter">
      <span v-if="entry.conditional" class="text-xs text-muted-foreground">Controlled by condition</span>
      <Switch
        v-else :model-value="!entry.disabled" :disabled="busy || dirty || !!saveError" :aria-label="`Enable ${entry.label ?? entry.name}`"
        :title="entry.disabled ? 'Disabled' : 'Enabled'"
        @update:model-value="toggle(entry, $event)"
      />
      <TooltipProvider :delay-duration="350" ignore-non-keyboard-focus>
        <div class="ml-1 flex items-center gap-1 border-l pl-3 max-sm:ml-0 max-sm:pl-1">
          <IconButton label="Cancel" :disabled="busy || !dirty" @click="discard(entry.id)"><X /></IconButton>
          <IconButton type="submit" :form="`plugin-config-${entry.id}`" label="Save" variant="default"
            :disabled="busy || !!saveError || !dirty" @click="!($event.currentTarget as HTMLButtonElement).form && save(entry.id)">
            <Check />
          </IconButton>
        </div>
      </TooltipProvider>
      <DropdownMenu :modal="false">
        <DropdownMenuTrigger as-child>
          <Button ref="actionsButton" type="button" size="icon-sm" variant="ghost" aria-label="Plugin actions" title="Plugin actions" :disabled="busy"><Ellipsis /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="shadow-md">
          <DropdownMenuItem :disabled="entry.disabled || entry.state === 'stopped'" @select="reload"><RotateCw />Reload</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" :disabled="!!saveError" @select="confirm = true"><Trash2 />Remove</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog v-model:open="confirm">
        <DialogContent @close-auto-focus.prevent="actionsButton?.$el.focus()">
          <DialogHeader>
            <DialogTitle class="break-all pr-8 leading-snug">Remove {{ entry.label ?? entry.name }}?</DialogTitle>
            <DialogDescription>{{ saveError ?? (index.children.get(entry.id)?.length ? 'This also removes all entries in the group.' : 'This removes the entry from the configuration.') }}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" @click="confirm = false">Cancel</Button>
            <Button type="button" variant="destructive" :disabled="busy || !!saveError" @click="confirm = false; remove(entry.id)">Confirm removal</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </template>
  </div>
</template>

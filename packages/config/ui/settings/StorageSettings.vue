<script setup lang="ts">
import { BrushCleaning, ChevronRight, RefreshCw, Trash2, X } from '@lucide/vue'
import type { MediaUsage } from '@satoriapp/storage'
import { Alert, AlertDescription, Button, Card, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useContext, useRpc } from '@satoriapp/ui'
import { DialogTrigger, TooltipProvider } from 'reka-ui'
import { computed, ref } from 'vue'
import type { StorageAction, StorageResult } from '../../shared/protocol.ts'
import IconButton from '../components/IconButton.vue'
import NativeFilePicker from './NativeFilePicker.vue'

const { rpc } = useContext()
const desktop = !!window.sadDesktop
const groups = {
  images: { label: 'Images', color: '#e55989' },
  videos: { label: 'Videos', color: '#9481db' },
  audio: { label: 'Audio', color: '#5b9cd9' },
  files: { label: 'Other files', color: '#45ad9a' },
}
const selected = ref<keyof MediaUsage>()
const revision = ref(0)
const { value: usage, status } = useRpc(() => {
  revision.value
  return rpc.call('config.mediaUsage')
})
const summary = computed(() => {
  if (!usage.value) return
  if (selected.value) return usage.value[selected.value]
  const parts = Object.values(usage.value)
  return { bytes: parts.reduce((n, item) => n + item.bytes, 0), count: parts.reduce((n, item) => n + item.count, 0) }
})

const units = ['B', 'KB', 'MB', 'GB', 'TB']
function size(bytes: number) {
  let unit = 0
  while (bytes >= 1000 && unit < units.length - 1) {
    bytes /= 1000
    unit++
  }
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[unit]}`
}

function select(key: keyof MediaUsage) {
  selected.value = selected.value === key ? undefined : key
}

const actions = {
  windows: ['Message windows', 'Reload messages in open chats. Other chats load when you open them.', 'Rebuild windows'],
  media: ['Media cache', 'Remove local copies of avatars, images and attachments. Files download again as needed.', 'Clear media cache'],
  all: ['Message windows and media cache', 'Clear cached media and reload open chats.', 'Rebuild windows and clear media'],
}
const pending = ref<StorageAction>()
const confirm = ref<StorageAction>()
const result = ref<StorageResult>({})
const error = ref('')

async function run(action: StorageAction) {
  pending.value = action
  error.value = ''
  result.value = {}
  try {
    result.value = await rpc.call('config.storage', { action })
    if (result.value.media) {
      selected.value = undefined
      revision.value++
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    pending.value = undefined
    confirm.value = undefined
  }
}
</script>

<template>
  <div class="min-h-0 flex-1 overflow-auto bg-sidebar dark:bg-background/60">
    <div class="mx-auto grid max-w-265 grid-cols-1 gap-5 px-6 py-5 max-sm:px-3.5">
      <TooltipProvider :delay-duration="350" ignore-non-keyboard-focus>
        <Card class="usage @container gap-3 px-5 py-4 max-sm:px-3" role="region" aria-label="Media cache" :aria-busy="status === 'pending'">
          <div class="flex min-h-8 items-center gap-2">
            <div v-if="summary" class="flex flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-1 text-muted-foreground" role="status">
              <strong class="text-2xl font-semibold tracking-tight text-foreground tabular-nums">{{ size(summary.bytes) }}</strong>
              <Button v-if="selected" type="button" size="xs" variant="secondary"
                :aria-label="`Show all media instead of ${groups[selected].label}`" @click="selected = undefined">{{ groups[selected].label }}<X /></Button>
              <span v-else>in media cache</span>
              <span class="ms-auto">{{ summary.count.toLocaleString() }} {{ summary.count === 1 ? 'file' : 'files' }}</span>
            </div>
            <p v-else-if="usage === null" class="flex-1 text-muted-foreground">Enable Storage to see the media cache.</p>
            <p v-else-if="status === 'pending'" class="loading-status flex-1 text-muted-foreground" role="status">Measuring media cache…</p>
            <p v-else role="alert" class="flex-1 text-destructive">Could not read the media cache.</p>
            <IconButton label="Refresh media usage" :disabled="status === 'pending' || !!pending" @click="revision++"><RefreshCw /></IconButton>
          </div>
          <template v-if="usage">
            <div class="flex h-3 gap-0.75 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <span v-for="({ color }, key) in groups" v-show="usage[key].bytes" :key="key" class="segment basis-0 cursor-pointer rounded-xs transition-opacity"
                :class="{ 'opacity-30': selected && selected !== key }" :style="{ background: color, flexGrow: usage[key].bytes }" @click="select(key)" />
            </div>
            <div class="-mx-2 flex flex-wrap justify-between gap-y-1 @max-[600px]:grid @max-[600px]:grid-cols-2 @max-[330px]:grid-cols-1" role="group" aria-label="Media type">
              <Button v-for="({ label, color }, key) in groups" :key="key" type="button" variant="ghost" size="sm" class="h-auto min-h-8 flex-wrap justify-start px-2 aria-pressed:bg-muted"
                :aria-pressed="key === selected" @click="select(key)">
                <span class="size-2.5 rounded-full" :style="{ background: color }" />{{ label }}
                <span class="font-normal text-muted-foreground tabular-nums">{{ size(usage[key].bytes) }}</span>
                <span class="sr-only">{{ usage[key].count }} {{ usage[key].count === 1 ? 'file' : 'files' }}</span>
              </Button>
            </div>
          </template>
        </Card>

        <div class="slot-stack -m-1 max-h-[min(62vh,36rem)] p-1"><sad-slot name="settings.storage" /></div>

        <Card class="gap-0 px-5 py-0 max-sm:px-3">
          <details class="group">
            <summary class="flex min-h-12 cursor-pointer list-none items-center justify-between font-medium">
              Local data <ChevronRight class="size-4 text-muted-foreground transition-transform duration-220 ease-(--ease-smooth) group-open:rotate-90" />
            </summary>
            <div v-for="([title, description, label], action) in actions" :key="action" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-t py-3">
              <div>
                <strong class="font-medium">{{ title }}</strong>
                <p class="mt-0.5 text-xs text-muted-foreground">{{ description }}</p>
                <p v-if="action !== 'all' && result[action]" role="status" class="mt-1 text-xs" :class="result[action] === 'ok' ? 'text-muted-foreground' : 'text-destructive'">
                  {{ result[action] === 'ok' ? (action === 'windows' ? 'Reload requested.' : 'Done.')
                    : result[action] === 'unavailable' ? `Enable ${action === 'media' ? 'Storage' : 'the Chat page'} to use this action.` : 'Could not finish. Please try again.' }}
                </p>
              </div>
              <Dialog :open="confirm === action" @update:open="open => { if (!pending) confirm = open ? action : undefined }">
                <DialogTrigger as-child>
                  <IconButton :label="label" :disabled="!!pending">
                    <RefreshCw v-if="action === 'windows'" /><Trash2 v-else-if="action === 'media'" /><BrushCleaning v-else />
                  </IconButton>
                </DialogTrigger>
                <DialogContent :show-close-button="!pending">
                  <DialogHeader>
                    <DialogTitle class="pe-6">{{ label }}?</DialogTitle>
                    <DialogDescription>
                      {{ description }}
                      <template v-if="action !== 'windows'">Files no longer available on the original platform may be lost.</template>
                      Your message history, drafts, read positions, accounts and settings will stay.
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter>
                    <Button type="button" variant="outline" :disabled="!!pending" @click="confirm = undefined">Cancel</Button>
                    <Button type="button" :variant="action === 'windows' ? 'default' : 'destructive'" :disabled="!!pending" @click="run(action)">{{ pending ? 'Working…' : label }}</Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </div>
            <NativeFilePicker v-if="desktop" class="border-t border-b-0" />
            <Alert v-if="error" variant="destructive" class="mb-3"><AlertDescription>{{ error }}</AlertDescription></Alert>
          </details>
        </Card>
      </TooltipProvider>
    </div>
  </div>
</template>

<style scoped>
@media (hover: hover) {
  .usage:has(.segment:hover) .segment:not(:hover) { opacity: .3; }
  .segment:hover { opacity: 1; }
}
</style>

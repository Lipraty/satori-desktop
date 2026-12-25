<script setup lang="ts">
import type { Context } from 'cordis'
import { provide, type Ref } from 'vue'
import { provideContext, provideElements, provideSlotContributions, type ElementContribution, type SlotContributions } from './composables/context.ts'
import { rpcConnectionKey } from './composables/rpc.ts'
import { provideTheme } from './composables/theme.ts'
import { Alert } from './components/ui/alert'
import AppLayout from './AppLayout.vue'

const props = defineProps<{
  ctx: Context
  slots: SlotContributions
  elements: ReadonlyMap<string, ElementContribution>
  providePages: () => void
  connected: Readonly<Ref<boolean>>
  status: { pending: boolean; error?: string }
}>()
provideContext(props.ctx)
provideSlotContributions(props.slots)
provideElements(props.elements)
props.providePages()
provide(rpcConnectionKey, props.connected)
provideTheme()
</script>

<template>
  <AppLayout :empty-message="status.pending ? 'Loading pages…' : status.error ? undefined : 'No pages are active.'" />
  <Alert v-if="status.error" variant="destructive" class="fixed inset-x-3 bottom-3 z-50 max-h-[50dvh] w-auto overflow-y-auto select-text">
    {{ status.error }}
  </Alert>
</template>

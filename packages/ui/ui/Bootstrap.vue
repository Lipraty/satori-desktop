<script setup lang="ts">
import type { Context } from 'cordis'
import { provide, type Ref } from 'vue'
import { provideContext, provideElements, provideSlotContributions, type ElementContribution, type SlotContributions } from './composables/context.ts'
import { PageOutlet } from './composables/pages.ts'
import { rpcConnectionKey } from './composables/rpc.ts'
import { brandAccents, provideTheme } from './composables/theme.ts'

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
const { mode, brand } = provideTheme()
</script>

<template>
  <sad-slot name="application-shell" single>
    <main class="satori-shell recovery" :data-mode="mode" :data-brand="brand" :style="{ '--brandAccent': brandAccents[brand].color }">
      <PageOutlet>
        <p v-if="!status.pending && !status.error" role="status">No pages are active.</p>
      </PageOutlet>
    </main>
  </sad-slot>
  <p v-if="status.error" class="host-status" role="alert">{{ status.error }}</p>
</template>

<style src="./styles/tokens.css"></style>
<style scoped>
.recovery { padding: 56px 20px; }
.host-status {
  position: fixed;
  inset: auto 12px 12px;
  z-index: 10;
  margin: 0;
  padding: 12px;
  border: 1px solid currentColor;
  border-radius: 6px;
  background: Canvas;
  color: CanvasText;
}
</style>

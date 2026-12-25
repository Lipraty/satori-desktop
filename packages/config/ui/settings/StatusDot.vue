<script setup lang="ts">
import type { ConfigEntryState } from '../../shared/protocol.ts'

defineProps<{ state: ConfigEntryState }>()

const colors = {
  active: 'bg-lime-500',
  stopped: 'bg-muted-foreground/45',
  failed: 'bg-destructive',
  pending: 'bg-amber-500',
  loading: 'bg-amber-500 motion-safe:animate-pulse',
}
</script>

<template>
  <span class="size-2 shrink-0 rounded-full" :class="colors[state]" :data-state="state" :title="state" aria-hidden="true" />
</template>

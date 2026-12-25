<script setup lang="ts">
defineProps<{ element: { attrs: { title?: string, preview?: string } } }>()
</script>

<template>
  <span class="inline-grid max-w-full gap-0.5 rounded-lg border bg-muted px-2.5 py-1.5 align-middle text-xs wrap-anywhere text-foreground">
    <strong class="font-semibold">{{ element.attrs.title || 'Forwarded messages' }}</strong>
    <span v-if="element.attrs.preview" class="whitespace-pre-line text-muted-foreground">{{ element.attrs.preview }}</span>
  </span>
</template>

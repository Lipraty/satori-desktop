<script setup lang="ts">
defineProps<{ element: { attrs: { id?: string, name?: string } } }>()
</script>

<template>
  <span class="inline-block rounded-lg bg-primary/10 px-1.5 text-xs font-medium text-primary dark:text-chart-1">
    {{ element.attrs.name || `[QQ face #${element.attrs.id}]` }}
  </span>
</template>

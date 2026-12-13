<script setup lang="ts">
defineProps<{ element: { attrs: { title?: string, preview?: string } } }>()
</script>

<template>
  <span class="forward">
    <strong>{{ element.attrs.title || 'Forwarded messages' }}</strong>
    <span v-if="element.attrs.preview" class="preview">{{ element.attrs.preview }}</span>
  </span>
</template>

<style scoped>
.forward {
  display: inline-grid;
  max-inline-size: 100%;
  gap: 2px;
  padding: 6px 10px;
  border: 1px solid var(--colorNeutralStroke2);
  border-radius: var(--borderRadiusMedium);
  background: var(--colorNeutralBackground2);
  color: var(--colorNeutralForeground1);
  font-size: var(--fontSizeBase200);
  line-height: var(--lineHeightBase200);
  vertical-align: middle;
  overflow-wrap: anywhere;
}
.forward strong { font-weight: var(--fontWeightSemibold); }
.preview { color: var(--colorNeutralForeground3); white-space: pre-line; }
</style>

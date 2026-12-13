<script setup lang="ts">
defineProps<{ element: { attrs: { id?: string, name?: string } } }>()
</script>

<template>
  <span class="face">{{ element.attrs.name || `[QQ face #${element.attrs.id}]` }}</span>
</template>

<style scoped>
.face {
  display: inline-block;
  padding-inline: 6px;
  border-radius: var(--borderRadiusLarge);
  background: var(--colorBrandBackground2);
  color: var(--colorBrandForeground1);
  font-size: var(--fontSizeBase200);
  line-height: var(--lineHeightBase200);
  font-weight: var(--fontWeightSemibold);
  vertical-align: baseline;
}
</style>

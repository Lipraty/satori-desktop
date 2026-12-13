<script setup lang="ts">
import { brandAccents, colorModes, useTheme } from '@satoriapp/ui'

const { mode, brand } = useTheme()
const emit = defineEmits<{ open: [] }>()
</script>

<template>
  <button
    class="appearance-status" type="button"
    :aria-label="`Appearance settings: ${colorModes[mode]}, ${brandAccents[brand].label}`"
    @click="emit('open')"
  >
    <span class="appearance-accent" aria-hidden="true" />
    <span class="appearance-mode">{{ colorModes[mode] }}</span>
  </button>
</template>

<style scoped>
.appearance-status {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: var(--borderRadiusMedium);
  background: transparent;
  color: var(--colorNeutralForeground2);
  font-size: var(--fontSizeBase300);
  line-height: var(--lineHeightBase300);
  transition: background-color var(--durationFast) var(--curveEasyEase);
}
.appearance-status:hover { background: var(--colorNeutralBackground1); }
.appearance-accent { width: 10px; height: 10px; border-radius: 50%; background: var(--colorBrandStroke1); }
@media (max-width: 500px) {
  .appearance-mode { display: none; }
}
</style>

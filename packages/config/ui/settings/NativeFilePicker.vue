<script setup lang="ts">
import { FluentIcon, useContext } from '@satoriapp/ui'
import { shallowRef } from 'vue'

const ctx = useContext()
const running = shallowRef(false)
const picked = shallowRef<string | null>(null)
const errorMessage = shallowRef('')

async function pick() {
  running.value = true
  picked.value = null
  errorMessage.value = ''
  try {
    picked.value = await ctx.rpc.call('native.pickFile')
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    running.value = false
  }
}
</script>

<template>
  <div class="file-picker">
    <div>
      <strong>File picker</strong>
      <p class="fluent-caption">Open the system file dialog.</p>
    </div>
    <button type="button" class="fluent-button" :disabled="running" @click="pick">
      <FluentIcon name="FolderOpen" :size="16" />
      Choose a file
    </button>
    <p v-if="picked" role="status" class="path fluent-caption">{{ picked }}</p>
    <p v-if="errorMessage" role="alert" class="fluent-alert path">{{ errorMessage }}</p>
  </div>
</template>

<style scoped>
.file-picker {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px 16px;
  min-height: 62px;
  padding-block: 12px;
  border-block-end: 1px solid var(--colorNeutralStroke2);
}
.file-picker strong { font-weight: var(--fontWeightSemibold); }
.file-picker p { margin: 3px 0 0; }
.path { grid-column: 1 / -1; overflow-wrap: anywhere; }

@media (max-width: 360px) {
  .file-picker { grid-template-columns: minmax(0, 1fr); justify-items: start; }
}
</style>

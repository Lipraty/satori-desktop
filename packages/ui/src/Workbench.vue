<script setup lang="ts">
import type { ImStatus } from '@satoriapp/protocol'
import type { WorkbenchAction } from './index'
import { onMounted, shallowRef } from 'vue'

const props = defineProps<{
  actions: ReadonlyMap<string, WorkbenchAction>
  readStatus: () => Promise<ImStatus>
}>()

const status = shallowRef<ImStatus>()
const statusError = shallowRef('')
const refreshing = shallowRef(false)
const activeAction = shallowRef<string>()
const actionResult = shallowRef('')
const actionError = shallowRef('')

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

async function refresh() {
  refreshing.value = true
  statusError.value = ''
  try {
    status.value = await props.readStatus()
  } catch (error) {
    status.value = undefined
    statusError.value = errorText(error)
  } finally {
    refreshing.value = false
  }
}

async function run(action: WorkbenchAction) {
  activeAction.value = action.id
  actionError.value = ''
  actionResult.value = ''
  try {
    actionResult.value = await action.run() ?? ''
  } catch (error) {
    actionError.value = errorText(error)
  } finally {
    activeAction.value = undefined
  }
}

onMounted(refresh)
</script>

<template>
  <main>
    <header>
      <p class="eyebrow">SATORI</p>
      <h1>Desktop</h1>
    </header>
    <section aria-labelledby="local-im">
      <div class="section-title">
        <h2 id="local-im">Local IM</h2>
        <button type="button" :disabled="refreshing" @click="refresh">Refresh</button>
      </div>
      <p v-if="refreshing" role="status">Checking the local service…</p>
      <p v-else-if="status" role="status">Ready · SQLite {{ status.sqliteVersion }}</p>
      <p v-else-if="statusError" role="alert">{{ statusError }}</p>
    </section>
    <section v-if="actions.size" aria-labelledby="desktop-actions">
      <h2 id="desktop-actions">Desktop actions</h2>
      <button v-for="[id, action] in actions" :key="id" type="button" :disabled="activeAction !== undefined" @click="run(action)">{{ action.label }}</button>
      <p v-if="actionResult" role="status" class="path">{{ actionResult }}</p>
      <p v-if="actionError" role="alert">{{ actionError }}</p>
    </section>
  </main>
</template>

<style>
:root { color-scheme: light dark; font-family: system-ui, sans-serif; color: CanvasText; background: Canvas; }
body { margin: 0; }
main { max-width: 42rem; margin: 0 auto; padding: clamp(1.5rem, 6vw, 4rem); }
header { padding-bottom: 1.5rem; }
.eyebrow { font-size: .75rem; font-weight: 650; letter-spacing: .16em; color: GrayText; }
h1 { margin: .25rem 0; font-size: 2.5rem; font-weight: 630; letter-spacing: -.04em; }
h2 { margin: 0 0 .5rem; font-size: 1rem; font-weight: 640; }
section { border-top: 1px solid color-mix(in srgb, CanvasText 18%, transparent); padding: 1.25rem 0; }
section p { margin: .65rem 0 0; }
.section-title { display: flex; align-items: baseline; justify-content: space-between; }
button { font: inherit; font-size: .9rem; color: ButtonText; background: ButtonFace; border: 1px solid ButtonBorder; border-radius: 6px; padding: .35rem .75rem; }
button + button { margin-left: .5rem; }
button:not(:disabled) { cursor: pointer; }
button:disabled { color: GrayText; }
.path { overflow-wrap: anywhere; }
</style>

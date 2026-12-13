<script setup lang="ts">
import type { NetworkLogin } from '@satoriapp/network'
import { useContext } from '@satoriapp/ui'
import { computed, nextTick, onScopeDispose, reactive, watch } from 'vue'
import type {} from '../../shared/protocol.ts'

interface QrState {
  expanded: boolean
  hasQr: boolean
  error: string
  busy: boolean
  revision: number
}

const props = defineProps<{ logins: readonly NetworkLogin[] }>()
const ctx = useContext()
const signInLogins = computed(() => props.logins.filter(login => !login.user?.id))
const states = reactive(new Map<number, QrState>())
const canvases = new Map<number, HTMLCanvasElement>()

watch(signInLogins, logins => {
  const selected = new Set(logins.map(login => login.sn))
  for (const [sn, state] of states) {
    if (!selected.has(sn)) {
      state.revision++
      states.delete(sn)
    }
  }
  for (const sn of selected) {
    if (!states.has(sn)) states.set(sn, { expanded: false, hasQr: false, error: '', busy: false, revision: 0 })
  }
}, { immediate: true, flush: 'sync' })

onScopeDispose(() => {
  for (const state of states.values()) state.revision++
})

function bindCanvas(sn: number, target: unknown) {
  if (target instanceof HTMLCanvasElement) canvases.set(sn, target)
  else canvases.delete(sn)
}

function current(sn: number, state: QrState, revision: number) {
  return states.get(sn) === state && state.revision === revision && state.expanded
}

async function loadQr(sn: number, state: QrState, revision: number) {
  const canvas = canvases.get(sn)
  if (!canvas || !current(sn, state, revision)) return
  try {
    const { dataUrl } = await ctx.rpc.call('qqnt.login.qr', { id: String(sn) })
    if (!current(sn, state, revision) || canvases.get(sn) !== canvas) return
    // Draw the PNG without granting the Electron renderer data: or blob: URL access.
    const bytes = Uint8Array.from(atob(dataUrl.slice('data:image/png;base64,'.length)), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    try {
      if (!current(sn, state, revision) || canvases.get(sn) !== canvas) return
      const context = canvas.getContext('2d')!
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      context.drawImage(bitmap, 0, 0)
      state.hasQr = true
    } finally {
      bitmap.close()
    }
  } catch {
    if (current(sn, state, revision)) state.error = 'Could not load a login QR code. Try refreshing the QR code.'
  }
}

async function showQr(sn: number, state: QrState) {
  const revision = ++state.revision
  state.expanded = true
  state.hasQr = false
  state.error = ''
  state.busy = true
  try {
    await nextTick()
    await loadQr(sn, state, revision)
  } finally {
    if (current(sn, state, revision)) state.busy = false
  }
}

async function refreshQr(sn: number, state: QrState) {
  const revision = ++state.revision
  state.busy = true
  state.error = ''
  try {
    await ctx.rpc.call('qqnt.login.refresh', { id: String(sn) })
    if (!current(sn, state, revision)) return
    state.hasQr = false
    await loadQr(sn, state, revision)
  } catch {
    if (current(sn, state, revision)) state.error = 'Could not refresh the login QR code.'
  } finally {
    if (current(sn, state, revision)) state.busy = false
  }
}
</script>

<template>
  <section v-if="states.size" class="fluent-panel" aria-labelledby="qqnt-title">
    <header class="fluent-panel-header">
      <h2 id="qqnt-title" class="fluent-panel-title">QQNT</h2>
    </header>
    <div class="fluent-panel-body login-body">
      <article v-for="[sn, state] of states" :key="sn" class="fluent-panel account">
        <header class="fluent-panel-header account-header">
          <h3 class="account-title">QQNT account #{{ sn }}</h3>
        </header>
        <div class="fluent-panel-body account-body" :aria-busy="state.busy">
          <button v-if="!state.expanded" type="button" class="fluent-button fluent-button--brand" :disabled="state.busy" @click="showQr(sn, state)">Scan to sign in</button>
          <template v-else>
            <p class="detail">Scan the QR code in QQ. Account status updates automatically.</p>
            <canvas v-show="state.hasQr" :ref="target => bindCanvas(sn, target)" class="qr" role="img" aria-label="QQ login QR code" />
            <p v-if="state.error" class="error" role="alert">{{ state.error }}</p>
            <button type="button" class="fluent-button fluent-button--brand" :disabled="state.busy" @click="refreshQr(sn, state)">Refresh QR</button>
          </template>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.login-body,
.account-body {
  display: grid;
  justify-items: start;
  gap: 12px;
}
.account {
  inline-size: min(100%, 520px);
  background: var(--colorNeutralBackground1);
  backdrop-filter: none;
}
.account-header {
  min-height: 44px;
  height: auto;
  flex-wrap: wrap;
  padding-block: 8px;
}
.account-title {
  margin: 0;
  font-size: var(--fontSizeBase400);
  line-height: var(--lineHeightBase400);
  font-weight: var(--fontWeightSemibold);
}
.detail,
.error {
  margin: 0;
  font-size: var(--fontSizeBase300);
  line-height: var(--lineHeightBase300);
  overflow-wrap: anywhere;
}
.detail { color: var(--colorNeutralForeground3); }
.error { color: var(--colorStatusDangerForeground1); }
.qr {
  max-inline-size: min(100%, 240px);
  height: auto;
  border-radius: var(--borderRadiusMedium);
  image-rendering: pixelated;
}
</style>

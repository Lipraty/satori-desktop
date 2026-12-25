<script setup lang="ts">
import type { NetworkLogin } from '../../../../../config/shared/protocol.ts'
import { Alert, Button, Card, useContext } from '@satoriapp/ui'
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import type {} from '../../shared/protocol.ts'

const props = defineProps<{ logins: readonly NetworkLogin[] }>()
const ctx = useContext()
const sn = computed(() => {
  const [login] = props.logins
  return login?.user?.id ? undefined : login?.sn
})
const expanded = ref(false)
const hasQr = ref(false)
const error = ref('')
const busy = ref(false)
const canvas = ref<HTMLCanvasElement>()
let revision = 0

watch(sn, () => {
  revision++
  expanded.value = false
  hasQr.value = false
  error.value = ''
  busy.value = false
}, { flush: 'sync' })

onScopeDispose(() => { revision++ })

async function requestQr() {
  if (sn.value === undefined || busy.value) return
  const id = String(sn.value)
  const request = revision
  const refresh = expanded.value
  let failure = 'Could not refresh the login QR code.'
  expanded.value = true
  busy.value = true
  error.value = ''
  try {
    if (refresh) await ctx.rpc.call('qqnt.login.refresh', { id })
    else await nextTick()
    if (request !== revision) return
    hasQr.value = false

    failure = 'Could not load a login QR code. Try refreshing the QR code.'
    const { dataUrl } = await ctx.rpc.call('qqnt.login.qr', { id })
    if (request !== revision) return
    // Draw the PNG without granting the Electron renderer data: or blob: URL access.
    const bytes = Uint8Array.from(atob(dataUrl.slice('data:image/png;base64,'.length)), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    try {
      if (request !== revision) return
      const target = canvas.value!
      const context = target.getContext('2d')!
      target.width = bitmap.width
      target.height = bitmap.height
      context.drawImage(bitmap, 0, 0)
      hasQr.value = true
    } finally {
      bitmap.close()
    }
  } catch {
    if (request === revision) error.value = failure
  } finally {
    if (request === revision) busy.value = false
  }
}
</script>

<template>
  <section v-if="sn !== undefined" class="panel" aria-labelledby="qqnt-title">
    <header class="panel-header">
      <h2 id="qqnt-title" class="panel-title">QQNT</h2>
    </header>
    <div class="panel-body grid gap-3">
      <Card size="sm" role="article" class="max-w-lg items-start px-4" :aria-busy="busy">
        <h3 class="font-medium">QQNT account #{{ sn }}</h3>
        <template v-if="expanded">
          <p class="text-muted-foreground">Scan the QR code in QQ. Account status updates automatically.</p>
          <canvas v-show="hasQr" ref="canvas" class="h-auto max-w-[min(100%,240px)] rounded-md [image-rendering:pixelated]" role="img" aria-label="QQ login QR code" />
          <Alert v-if="error" variant="destructive">{{ error }}</Alert>
        </template>
        <Button type="button" :disabled="busy" @click="requestQr">{{ expanded ? 'Refresh QR' : 'Scan to sign in' }}</Button>
      </Card>
    </div>
  </section>
</template>

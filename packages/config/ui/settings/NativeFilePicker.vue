<script setup lang="ts">
import { FolderOpen } from '@lucide/vue'
import { Alert, AlertDescription, Button, useContext } from '@satoriapp/ui'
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
  <div class="grid min-h-15.5 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b py-3 max-[360px]:grid-cols-1 max-[360px]:justify-items-start">
    <div>
      <strong class="font-medium">File picker</strong>
      <p class="mt-1 text-xs text-muted-foreground">Open the system file dialog.</p>
    </div>
    <Button type="button" variant="outline" :disabled="running" @click="pick">
      <FolderOpen />
      Choose a file
    </Button>
    <p v-if="picked" role="status" class="col-span-full break-all text-xs text-muted-foreground">{{ picked }}</p>
    <Alert v-if="errorMessage" variant="destructive" class="col-span-full break-all">
      <AlertDescription>{{ errorMessage }}</AlertDescription>
    </Alert>
  </div>
</template>

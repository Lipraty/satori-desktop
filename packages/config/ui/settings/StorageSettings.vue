<script setup lang="ts">
import { Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useContext } from '@satoriapp/ui'
import { DialogTrigger } from 'reka-ui'
import { ref } from 'vue'
import type { StorageAction, StorageResult } from '../../shared/protocol.ts'

const { rpc } = useContext()
const actions = {
  windows: ['Message windows', 'Reload messages in open chats. Other chats load when you open them.', 'Rebuild windows'],
  media: ['Media cache', 'Remove local copies of avatars, images and attachments. Files download again as needed.', 'Clear media cache'],
  all: ['Message windows and media cache', 'Clear cached media and reload open chats.', 'Rebuild windows and clear media'],
}
const pending = ref<StorageAction>()
const confirm = ref<StorageAction>()
const result = ref<StorageResult>({})
const error = ref('')

async function run(action: StorageAction) {
  pending.value = action
  error.value = ''
  result.value = {}
  try {
    result.value = await rpc.call('config.storage', { action })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    pending.value = undefined
    confirm.value = undefined
  }
}
</script>

<template>
  <div class="min-h-0 flex-1 overflow-auto px-6 py-5 max-[570px]:px-3.5">
    <section class="mx-auto max-w-215" aria-labelledby="storage-title">
      <h3 id="storage-title" class="mb-2 text-lg font-medium">Local data</h3>
      <p class="mb-2 text-sm text-muted-foreground">These actions keep your message history, drafts, read positions, accounts and settings.</p>
      <div v-for="([title, description, label], action) in actions" :key="action"
        class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b py-4 max-[460px]:grid-cols-1 max-[460px]:justify-items-start">
        <div>
          <strong class="font-medium">{{ title }}</strong>
          <p class="mt-1 text-xs text-muted-foreground">{{ description }}</p>
        </div>
        <Dialog :open="confirm === action" @update:open="open => { if (!pending) confirm = open ? action : undefined }">
          <DialogTrigger as-child>
            <Button type="button" variant="outline" size="sm" :disabled="!!pending">{{ label }}</Button>
          </DialogTrigger>
          <DialogContent :show-close-button="!pending">
            <DialogHeader>
              <DialogTitle>{{ label }}?</DialogTitle>
              <DialogDescription>
                {{ description }}
                <template v-if="action !== 'windows'">Files no longer available on the original platform may be lost.</template>
                Your message history, drafts, read positions, accounts and settings will stay.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" :disabled="!!pending" @click="confirm = undefined">Cancel</Button>
              <Button type="button" :variant="action === 'windows' ? 'default' : 'destructive'" :disabled="!!pending" @click="run(action)">{{ pending ? 'Working…' : label }}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      <div class="mt-4 space-y-1 text-sm" role="status">
        <p v-for="(status, step) in result" :key="step" :class="status === 'ok' ? 'text-muted-foreground' : 'text-destructive'">
          {{ actions[step][0] }}: {{ status === 'ok' ? (step === 'windows' ? 'Reload requested.' : 'Done.')
            : status === 'unavailable' ? `Enable ${step === 'media' ? 'Storage' : 'the Chat page'} to use this action.` : 'Could not finish. Please try again.' }}
        </p>
      </div>
      <Alert v-if="error" variant="destructive"><AlertDescription>{{ error }}</AlertDescription></Alert>
    </section>
  </div>
</template>

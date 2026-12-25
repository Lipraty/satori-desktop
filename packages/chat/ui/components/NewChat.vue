<script setup lang="ts">
import {
  Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader,
  DialogTitle, Input, NativeSelect, NativeSelectOption,
} from '@satoriapp/ui'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Universal } from '@satoriapp/protocol'
import { accountLabel, loginKey, type ConversationTarget } from '../../shared/protocol.ts'
import { useIM } from '../composables/useIM.ts'

const props = defineProps<{ logins?: readonly Universal.Login[], accountError: string }>()
const im = useIM()
const emit = defineEmits<{ close: [], created: [target: ConversationTarget], retry: [] }>()
const open = ref(true)
const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
const userInput = ref<{ $el: HTMLInputElement } | null>(null)
const accounts = computed(() => props.accountError ? undefined :
  props.logins?.filter(login => login.status === Universal.Status.ONLINE && login.features.includes('user.channel.create')))
const accountId = ref<string>()
watch(accounts, next => {
  if (next && !next.some(login => loginKey(login) === accountId.value)) accountId.value = next[0] && loginKey(next[0])
}, { immediate: true })
const account = computed(() => accounts.value?.find(login => loginKey(login) === accountId.value))
const userId = ref('')
const submitting = ref(false)
const submitError = ref('')

function setOpen(value: boolean) {
  open.value = value
  if (!value) emit('close')
}

function focusUserInput(event: Event) {
  event.preventDefault()
  userInput.value?.$el.focus()
}

function restoreFocus(event: Event) {
  event.preventDefault()
  previouslyFocused?.focus()
}

onBeforeUnmount(() => { open.value = false })

async function createChat() {
  const selected = account.value
  const id = userId.value.trim()
  if (!selected || !id || submitting.value) return
  submitting.value = true
  submitError.value = ''
  try {
    const channel = await im.login(selected).createDirectChannel(id)
    if (open.value) {
      emit('created', { login: selected, channel, user: { id } })
      setOpen(false)
    }
  } catch (cause) {
    submitError.value = String(cause)
  } finally {
    submitting.value = false
  }
}

</script>

<template>
  <Dialog :open="open" @update:open="setOpen">
    <DialogContent
      class="max-h-[calc(100vh-24px)] w-[calc(100vw-24px)] gap-4 overflow-y-auto sm:max-w-[360px]"
      @open-auto-focus="focusUserInput" @close-auto-focus="restoreFocus" @pointer-down-outside.prevent
    >
      <DialogHeader>
        <DialogTitle>New chat</DialogTitle>
        <DialogDescription class="sr-only">Open a direct chat with a user.</DialogDescription>
      </DialogHeader>
      <form class="grid gap-3" @submit.prevent="createChat">
        <div class="grid min-w-0 gap-1">
          <label for="new-chat-account">Account</label>
          <NativeSelect
            id="new-chat-account" :model-value="accountId" class="w-full" :disabled="!accounts?.length || submitting"
            @update:model-value="accountId = String($event)"
          >
            <NativeSelectOption v-for="item in accounts" :key="loginKey(item)" :value="loginKey(item)">
              {{ accountLabel(item) }}
            </NativeSelectOption>
          </NativeSelect>
        </div>
        <p v-if="!accounts && !accountError" class="text-xs text-muted-foreground" role="status">Loading accounts…</p>
        <div v-else-if="accountError" class="grid justify-items-start gap-2">
          <Alert variant="destructive"><AlertDescription class="break-words">{{ accountError }}</AlertDescription></Alert>
          <Button type="button" variant="outline" @click="emit('retry')">Retry accounts</Button>
        </div>
        <p v-else-if="!accounts?.length" class="text-xs text-muted-foreground" role="status">
          No connected accounts support opening direct chats.
        </p>
        <p v-if="submitting" class="text-xs text-muted-foreground" role="status">The request may finish if you close this window.</p>
        <div class="grid min-w-0 gap-1">
          <label for="new-chat-user">User ID</label>
          <Input
            id="new-chat-user" ref="userInput" :model-value="userId" autofocus autocomplete="off" spellcheck="false" :disabled="submitting"
            @update:model-value="userId = String($event)"
          />
        </div>
        <Alert v-if="submitError" variant="destructive"><AlertDescription class="break-words">{{ submitError }}</AlertDescription></Alert>
        <DialogFooter>
          <Button type="button" variant="outline" @click="setOpen(false)">{{ submitting ? 'Close' : 'Cancel' }}</Button>
          <Button type="submit" :disabled="!account || !userId.trim() || submitting">
            {{ submitting ? 'Opening…' : 'Open chat' }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>

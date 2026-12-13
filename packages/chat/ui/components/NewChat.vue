<script setup lang="ts">
import { useContext, useRpc } from '@satoriapp/ui'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import type { PersonLogin } from '../../shared/protocol.ts'

const rpc = useContext().rpc
const emit = defineEmits<{ close: [], created: [id: string] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const query = shallowRef({ watch: true })
const { value: logins, status: accountStatus, error: accountFailure } = useRpc(() => rpc.call('chat.login.list', query.value))
const accountError = computed(() => {
  const cause = accountFailure.value
  if (cause !== undefined) return cause instanceof Error ? cause.message : String(cause)
  return accountStatus.value === 'cancelled' ? 'Host connection lost.' : ''
})
const accounts = computed(() => accountError.value ? undefined :
  logins.value?.filter(login => login.status === 1 && login.user?.id && login.platform))
const accountSn = ref<number>()
watch(accounts, next => {
  if (next && !next.some(login => login.sn === accountSn.value)) accountSn.value = next[0]?.sn
}, { immediate: true })
const account = computed(() => accounts.value?.find(login => login.sn === accountSn.value))
const userId = ref('')
const submitting = ref(false)
const submitError = ref('')

function accountLabel(login: PersonLogin) {
  const { user, platform } = login
  const label = `${user!.name || user!.id} (${user!.id}) · ${platform}`
  return accounts.value?.some(item =>
    item.sn !== login.sn && item.user?.id === user!.id &&
    item.user?.name === user!.name && item.platform === platform,
  ) ? `${label} — ${login.adapter} #${login.sn}` : label
}

async function createChat() {
  const selected = account.value
  const user_id = userId.value.trim()
  if (!selected || !user_id || submitting.value) return
  submitting.value = true
  submitError.value = ''
  try {
    const result = await rpc.call('chat.user.channel.create', {
      login: { sn: selected.sn }, body: { user_id },
    })
    if (dialog.value?.open) {
      emit('created', result.conversation_id)
      dialog.value.close()
    }
  } catch (cause) {
    submitError.value = String(cause)
  } finally {
    submitting.value = false
  }
}

onMounted(() => dialog.value!.showModal())
</script>

<template>
  <dialog ref="dialog" aria-labelledby="new-chat-title" @close="emit('close')">
    <form @submit.prevent="createChat">
      <h2 id="new-chat-title">New chat</h2>
      <label class="field" for="new-chat-account">
        Account
        <select id="new-chat-account" v-model="accountSn" class="fluent-input" :disabled="!accounts?.length || submitting">
          <option v-for="item in accounts" :key="item.sn" :value="item.sn">
            {{ accountLabel(item) }}
          </option>
        </select>
      </label>
      <p v-if="!accounts && !accountError" class="fluent-caption" role="status">Loading accounts…</p>
      <div v-else-if="accountError" class="account-error">
        <p class="fluent-alert" role="alert">{{ accountError }}</p>
        <button type="button" class="fluent-button" @click="query = { watch: true }">Retry accounts</button>
      </div>
      <p v-else-if="!accounts?.length" class="fluent-caption" role="status">
        No connected accounts. Check your account connection or adapter.
      </p>
      <p v-if="submitting" class="fluent-caption" role="status">The request may finish if you close this window.</p>
      <label class="field" for="new-chat-user">
        User ID
        <input id="new-chat-user" v-model="userId" class="fluent-input" autofocus autocomplete="off" spellcheck="false" :disabled="submitting">
      </label>
      <p v-if="submitError" class="fluent-alert" role="alert">{{ submitError }}</p>
      <div class="actions">
        <button type="button" class="fluent-button" @click="dialog!.close()">{{ submitting ? 'Close' : 'Cancel' }}</button>
        <button type="submit" class="fluent-button fluent-button--brand" :disabled="!account || !userId.trim() || submitting">
          {{ submitting ? 'Opening…' : 'Open chat' }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(360px, calc(100vw - 24px));
  max-height: calc(100vh - 24px);
  padding: 16px;
  border: 1px solid var(--colorNeutralStroke1);
  border-radius: var(--borderRadiusLarge);
  background: var(--colorNeutralBackground1);
  color: var(--colorNeutralForeground1);
  overflow: auto;
}
dialog::backdrop { background: rgb(0 0 0 / 55%); }
form { display: grid; gap: 12px; }
h2 { margin: 0; font-size: var(--fontSizeBase400); line-height: var(--lineHeightBase400); }
p { margin: 0; overflow-wrap: anywhere; }
.field { display: grid; gap: 4px; min-width: 0; }
.field :is(input, select) { width: 100%; }
.account-error { display: grid; justify-items: start; gap: 8px; }
.actions { display: flex; flex-wrap: wrap; justify-content: end; gap: 8px; }
</style>

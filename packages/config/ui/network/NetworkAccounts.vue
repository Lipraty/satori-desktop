<script setup lang="ts">
import type { NetworkLogin } from '../../shared/protocol.ts'

defineProps<{ logins?: readonly NetworkLogin[], loading?: boolean }>()

function statusLabel(status: number) {
  switch (status) {
    case 0: return 'Offline'
    case 1: return 'Online'
    case 2: return 'Connecting'
    case 3: return 'Disconnecting'
    case 4: return 'Reconnecting'
    default: return `Status ${status}`
  }
}

function statusTone(status: number) {
  if (status === 1) return 'success'
  if (status === 2 || status === 3 || status === 4) return 'warning'
  if (status === 0) return 'danger'
  return undefined
}
</script>

<template>
  <p v-if="loading" class="fluent-caption" role="status">Loading accounts…</p>
  <p v-else-if="!logins" class="fluent-caption" role="status">Accounts are unavailable.</p>
  <p v-else-if="!logins.length" class="fluent-caption">No accounts reported by this connection.</p>
  <ul v-else class="accounts">
    <li v-for="login in logins" :key="login.sn" class="account">
      <div class="identity">
        <strong>{{ login.user?.name || login.user?.id || `${login.platform} #${login.sn}` }}</strong>
        <span class="fluent-caption">{{ login.user?.id ? `${login.user.id} · ` : '' }}{{ login.platform }} · #{{ login.sn }}</span>
      </div>
      <span class="fluent-badge" role="status" :data-tone="statusTone(login.status)">{{ statusLabel(login.status) }}</span>
    </li>
  </ul>
</template>

<style scoped>
.accounts { display: grid; gap: 8px; list-style: none; margin: 0; padding: 0; }
.account { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 10px 12px; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusLarge); background: var(--colorNeutralBackground1); }
.identity { display: grid; min-width: 0; overflow-wrap: anywhere; }
p { margin: 0; }
</style>

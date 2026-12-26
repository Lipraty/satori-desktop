<script setup lang="ts">
import { ArrowDown, ChevronRight, Search } from '@lucide/vue'
import { Button, Card, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input, useRpc } from '@satoriapp/ui'
import { computed, ref, watch } from 'vue'
import { accountLabel } from '../../shared/protocol.ts'
import { present } from '../composables/useChatChannels.ts'
import { useIM } from '../composables/useIM.ts'
import ChatAvatar from './ChatAvatar.vue'

const { value: list, status } = useRpc(useIM().getConversationList)
const search = ref('')
const column = ref<'activity' | 'unread'>('activity')
const ascending = ref(false)

function sortBy(next: typeof column.value) {
  ascending.value = column.value === next && !ascending.value
  column.value = next
}

const channels = computed(() => list.value?.data.map(resource => ({
  ...present(resource),
  activity: resource.message?.createdAt ?? resource.message?.timestamp,
})) ?? [])
const matches = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  const direction = ascending.value ? 1 : -1
  return channels.value.filter(row => !query || [row.name, row.platform, row.self_name, row.self_id, row.channel_id]
    .some(field => field.toLocaleLowerCase().includes(query)),
  ).sort((a, b) => {
    if (column.value === 'unread') return direction * (a.resource.unread - b.resource.unread)
    if (a.activity === undefined || b.activity === undefined) return Number(a.activity === undefined) - Number(b.activity === undefined)
    return direction * (a.activity - b.activity)
  })
})

const detailId = ref<string>()
const open = ref(false)
const detail = computed(() => detailId.value && channels.value.find(row => row.conversation_id === detailId.value))
watch([detail, status], ([row, state]) => {
  if (!row || state === 'failed' || state === 'cancelled') open.value = false
})

const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
function lastActivity(timestamp: number) {
  const day = new Date(timestamp)
  const today = new Date()
  if (day.toDateString() === today.toDateString()) return time.format(day)
  const year = today.getFullYear()
  today.setDate(today.getDate() - 1)
  if (day.toDateString() === today.toDateString()) return 'Yesterday'
  return day.getFullYear() === year ? date.format(day) : day.toLocaleDateString()
}
</script>

<template>
  <section aria-labelledby="conversation-data-title" class="@container min-w-0 tabular-nums">
    <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2.5">
      <h3 id="conversation-data-title" class="text-base font-medium">Conversations</h3>
      <div class="relative w-full @md:w-54">
        <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input v-model="search" type="search" aria-label="Search conversations" placeholder="Search conversations" class="pl-9" />
      </div>
    </div>
    <Card class="gap-0 overflow-clip px-1.5 py-0">
      <div class="columns sticky top-0 z-10 min-h-9 border-b bg-card text-xs font-medium text-muted-foreground">
        <span class="truncate">Conversation</span>
        <Button type="button" variant="ghost" size="xs" class="-ms-2 justify-self-start" :aria-label="`Sort by last activity, ${column === 'activity' && !ascending ? 'ascending' : 'descending'}`" @click="sortBy('activity')">
          <span class="@max-sm:hidden">Last activity</span><span class="@sm:hidden">Activity</span>
          <ArrowDown v-if="column === 'activity'" :class="{ 'rotate-180': ascending }" aria-hidden="true" />
        </Button>
        <span class="platform text-end">Platform</span>
        <Button type="button" variant="ghost" size="xs" class="-me-2 justify-self-end" :aria-label="`Sort by unread, ${column === 'unread' && !ascending ? 'ascending' : 'descending'}`" @click="sortBy('unread')">
          Unread<ArrowDown v-if="column === 'unread'" :class="{ 'rotate-180': ascending }" aria-hidden="true" />
        </Button>
      </div>
      <p v-if="status === 'pending'" class="loading-status py-10 text-center text-muted-foreground" role="status">Loading conversations…</p>
      <p v-else-if="status === 'failed' || status === 'cancelled'" class="py-10 text-center text-destructive" role="alert">
        {{ status === 'cancelled' ? 'Host connection lost.' : 'Could not load conversations.' }}
      </p>
      <p v-else-if="!matches.length" class="py-10 text-center text-muted-foreground" role="status">
        {{ channels.length ? 'No matching conversations.' : 'No conversations yet.' }}
      </p>
      <div v-else class="py-0.5">
        <button v-for="row in matches" :key="row.conversation_id" type="button" aria-haspopup="dialog"
          class="columns entry group relative w-full scroll-mt-9 rounded-lg transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
          @click="detailId = row.conversation_id; open = true">
          <span class="flex min-w-0 items-center gap-2.5">
            <ChatAvatar class="portrait size-8 text-xs font-medium" :name="row.name" :login="row.resource.login" />
            <span class="min-w-0">
              <span class="block truncate font-medium">{{ row.name }}</span>
              <span class="sr-only">{{ row.self_name }} · {{ row.self_id }}</span>
              <span class="compact-platform truncate text-xs text-muted-foreground">{{ row.platform }}</span>
            </span>
          </span>
          <span class="truncate text-muted-foreground">
            <span class="sr-only">Last activity: </span>{{ row.activity === undefined ? '—' : lastActivity(row.activity) }}
          </span>
          <span class="platform truncate text-end text-muted-foreground">{{ row.platform }}</span>
          <span class="truncate text-end font-medium">{{ row.resource.unread.toLocaleString() }}<span class="sr-only"> unread</span></span>
          <ChevronRight class="arrow size-4 text-muted-foreground transition-transform motion-safe:group-hover:translate-x-0.5" aria-hidden="true" />
        </button>
      </div>
    </Card>
    <Dialog v-model:open="open">
      <DialogContent v-if="detail" class="gap-3" @close-auto-focus="detailId = undefined">
        <DialogHeader class="pe-7">
          <DialogTitle class="flex items-center gap-2.5">
            <ChatAvatar class="size-8 text-xs font-medium" :name="detail.name" :login="detail.resource.login" />
            {{ detail.name }}
          </DialogTitle>
          <DialogDescription>Conversation details</DialogDescription>
        </DialogHeader>
        <dl class="divide-y tabular-nums select-text">
          <div><dt>Account</dt><dd>{{ accountLabel(detail.resource.login) }}</dd></div>
          <div><dt>Channel ID</dt><dd>{{ detail.channel_id }}</dd></div>
          <div><dt>Last activity</dt><dd>{{ detail.activity === undefined ? 'Unknown' : fullDate.format(detail.activity) }}</dd></div>
          <div><dt>Unread</dt><dd>{{ detail.resource.unread.toLocaleString() }}</dd></div>
          <div><dt>Pinned</dt><dd>{{ detail.resource.pinned ? 'Yes' : 'No' }}</dd></div>
        </dl>
      </DialogContent>
    </Dialog>
  </section>
</template>

<style scoped>
.columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(105px, .5fr) 105px 90px 16px;
  column-gap: 16px;
  align-items: center;
  padding-inline: 13px;
  text-align: start;
}
.columns > button svg { transition: rotate 240ms var(--ease-smooth) }
.entry { min-height: clamp(52px, 8.35vh, 64px) }
.entry + .entry::before {
  content: ''; position: absolute; inset: 0 13px auto 55px; height: 1px; background: var(--border);
}
.entry:hover::before, .entry:hover + .entry::before { opacity: 0 }
.compact-platform { display: none }
@container (width < 38rem) {
  .columns { grid-template-columns: minmax(0, 1fr) 100px 72px 16px; column-gap: 8px; padding-inline: 6px }
  .platform { display: none }
  .compact-platform { display: block }
  .entry + .entry::before { inset-inline: 48px 6px }
}
@container (width < 24rem) {
  .columns { grid-template-columns: minmax(0, 1fr) 80px 62px; column-gap: 5px; padding-inline: 3px; font-size: 12px }
  .portrait, .arrow { display: none }
  .entry + .entry::before { inset-inline: 3px }
}
dl > div { display: flex; justify-content: space-between; gap: 16px; padding-block: 10px }
dt { flex: none; color: var(--muted-foreground) }
dd { text-align: end }
</style>

<script setup lang="ts">
import { ChevronDown, ChevronRight, Plus, Settings2, X } from '@lucide/vue'
import { resolveMedia } from '@satoriapp/element/attributes'
import { Alert, AlertDescription, Avatar, AvatarFallback, AvatarImage, Button, Card, Dialog, DialogContent, DialogTitle, useContext, useRpc } from '@satoriapp/ui'
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useConfigTree } from '../useConfigEditor.ts'
import { loginName, statusLabel } from './login.ts'
import NetworkEditor from './NetworkEditor.vue'

const props = defineProps<{ adapterId?: string }>()
const editor = useConfigTree()
const mediaBase = useContext().get('mediaBase')!
const { rpc, retry, snapshot, snapshotError, saveError, mutationError, busy, config: { values: configDrafts } } = editor
const { value: accounts, status } = useRpc(() => rpc.call('adapter.logins', { watch: true }))
const networks = computed(() => snapshot.value?.entries.filter(entry => entry.adapter) ?? [])
const catalog = computed(() => snapshot.value?.catalog.filter(plugin => plugin.adapter) ?? [])
const picker = ref<'add' | 'manage'>('add')
const pickerOpen = ref(false)
const target = ref<{ adapter_id?: string, sn?: number }>()
if (props.adapterId) target.value = { adapter_id: props.adapterId }
const entry = computed(() => {
  const id = target.value?.adapter_id
  if (id) return networks.value.find(network => network.id === id)
})
const selected = computed(() => {
  const value = target.value
  if (value) return accounts.value?.find(login => login.adapter_id === value.adapter_id && (value.sn === undefined || login.sn === value.sn))
})
const shared = computed(() => {
  const id = entry.value?.id
  return !!id && (accounts.value ?? []).filter(login => login.adapter_id === id).length > 1
})
const list = useTemplateRef('list')
function revealAccount() {
  list.value?.querySelector('.raised')?.scrollIntoView({ block: 'nearest' })
}
watch([() => entry.value?.id, () => selected.value?.sn], revealAccount, { flush: 'post' })

function openPicker(mode: 'add' | 'manage') {
  picker.value = mode
  pickerOpen.value = true
}

function manage(id: string) {
  pickerOpen.value = false
  target.value = { adapter_id: id }
}
</script>

<template>
  <section class="panel h-full" aria-labelledby="network-title">
    <header class="panel-header">
      <h2 id="network-title" class="panel-title shrink-0">Chat Network</h2>
      <div class="flex min-w-0 items-center gap-2">
        <div class="slot-actions"><sad-slot name="network.header" /></div>
        <Button type="button" variant="ghost" size="icon-sm" title="Manage networks" aria-label="Manage networks"
          :disabled="!networks.length || !!snapshotError" @click="openPicker('manage')"><Settings2 /></Button>
        <Button type="button" variant="outline" size="icon-sm" title="Add account" aria-label="Add account"
          :disabled="busy || !snapshot || !!snapshotError || !!saveError" @click="openPicker('add')"><Plus /></Button>
      </div>
    </header>
    <Alert v-if="saveError" variant="destructive" class="m-3 w-auto shrink-0">
      <AlertDescription>{{ saveError }}</AlertDescription>
    </Alert>
    <div v-if="snapshot && !snapshotError" ref="list" class="accounts min-h-0 flex-1 scroll-pt-12 overflow-y-auto px-5 pb-4 max-sm:px-3">
      <Card v-if="entry && !selected" :key="entry.id" class="raised gap-0 py-0" aria-label="Network setup">
        <header class="flex items-center justify-between gap-2 px-4 py-3">
          <h3 class="truncate text-base font-semibold">{{ entry.label ?? entry.name }}</h3>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" @click="target = undefined"><X /></Button>
        </header>
        <NetworkEditor :entry="entry" :editor="editor" :shared="shared" />
      </Card>
      <p v-if="status === 'pending'" class="loading-status py-4 text-sm text-muted-foreground" role="status">Loading accounts…</p>
      <Alert v-else-if="status === 'failed' || status === 'cancelled'" class="my-4" variant="destructive">
        <AlertDescription>Accounts are unavailable.</AlertDescription>
      </Alert>
      <p v-else-if="!accounts?.length && !entry" class="py-12 text-center text-muted-foreground">No accounts yet.{{ saveError ? '' : ' Use + to add one.' }}</p>
      <template v-if="accounts?.length">
        <div class="columns labels sticky top-0 z-10 border-b bg-card py-2.5 text-xs font-medium text-muted-foreground" aria-hidden="true">
          <span>Account</span><span>Platform</span><span class="user-id">User ID</span><span>Status</span>
        </div>
        <div role="list" aria-label="Accounts">
          <Card v-for="login in accounts" :key="`${login.adapter_id}:${login.sn}`" role="listitem"
            class="row gap-0 py-0" :class="{ raised: selected === login }">
            <Button type="button" variant="ghost" class="columns my-2 h-auto w-full rounded-lg border-0 py-1.5 text-left font-normal focus-visible:ring-inset"
              :aria-expanded="selected === login" @click="target = selected === login ? undefined : { adapter_id: login.adapter_id, sn: login.sn }">
              <strong class="flex min-w-0 items-center gap-2.5 text-[15px] leading-5 font-medium">
                <Avatar :key="login.user?.avatar" class="size-9" aria-hidden="true">
                  <AvatarImage v-if="login.user?.avatar" :src="resolveMedia(login.user.avatar, mediaBase)" alt="" />
                  <AvatarFallback class="text-sm">{{ loginName(login).match(/\S/u)?.[0].toLocaleUpperCase() }}</AvatarFallback>
                </Avatar>
                <span class="truncate" :title="loginName(login)">{{ loginName(login) }}</span>
                <span v-if="login.adapter_id && configDrafts.has(login.adapter_id)" class="size-1.5 shrink-0 rounded-full bg-primary" title="Unsaved changes" />
                <span class="slot-badge" aria-hidden="true" inert><sad-slot name="network.account.badge" :login="login" /></span>
              </strong>
              <span class="platform truncate">{{ login.native ? 'Satori IM' : login.platform }}</span>
              <span class="user-id truncate font-mono text-xs text-muted-foreground" :title="login.user?.id">{{ login.user?.id || '—' }}</span>
              <span class="status flex items-center gap-2 text-[13px] text-muted-foreground">
                <span class="size-1.5 shrink-0 rounded-full" :class="login.status === 1 ? 'bg-emerald-500' : login.status === 0 ? 'bg-muted-foreground/50' : 'bg-amber-500'" />
                {{ statusLabel(login.status) }}
              </span>
              <ChevronDown class="chevron size-4 text-muted-foreground transition-transform duration-260 ease-(--ease-smooth)" :class="{ 'rotate-180': selected === login }" />
            </Button>
            <Transition name="expand" @after-enter="revealAccount">
              <div v-if="selected === login" class="flow-root">
                <NetworkEditor v-if="entry" :entry="entry" :editor="editor" :login="login" :shared="shared" />
                <p v-else class="border-t p-4 text-sm text-muted-foreground">No local settings for this account.</p>
                <div class="slot-actions mx-3 mb-3"><sad-slot name="network.account.actions" :login="login" /></div>
                <div class="slot-stack mx-3 mb-3"><sad-slot name="network.account.info" :login="login" /></div>
              </div>
            </Transition>
          </Card>
        </div>
      </template>
      <Dialog v-model:open="pickerOpen">
        <DialogContent :aria-describedby="undefined">
          <DialogTitle>{{ picker === 'add' ? 'Add account' : 'Manage networks' }}</DialogTitle>
          <Alert v-if="saveError || mutationError && !mutationError.id" variant="destructive">
            <AlertDescription>{{ saveError ?? mutationError?.message }}</AlertDescription>
          </Alert>
          <div class="max-h-[60vh] overflow-auto">
            <template v-if="picker === 'add'">
              <Button v-for="plugin in catalog" :key="plugin.name" type="button" variant="ghost"
                class="h-auto min-h-10 w-full flex-col items-start gap-0.5 rounded-lg px-3 py-2 text-left whitespace-normal" :disabled="busy || !!saveError" @click="editor.create(plugin.name, false, undefined, manage)">
                <strong class="break-all font-medium">{{ plugin.label ?? plugin.name }}</strong>
                <code v-if="plugin.label && plugin.label !== plugin.name" class="break-all text-xs text-muted-foreground">{{ plugin.name }}</code>
              </Button>
              <p v-if="!catalog.length" class="text-muted-foreground">No chat networks are available to add.</p>
            </template>
            <template v-else>
              <Button v-for="network in networks" :key="network.id" type="button" variant="ghost"
                class="h-auto w-full justify-start gap-3 rounded-lg px-3 py-2 text-left" @click="manage(network.id)">
                <span class="grid min-w-0 flex-1">
                  <span class="truncate">{{ network.label ?? network.name }}</span>
                  <code class="truncate text-xs text-muted-foreground">{{ network.id }}</code>
                </span>
                <span v-if="configDrafts.has(network.id)" class="size-1.5 rounded-full bg-primary" title="Unsaved changes" />
                <span class="text-xs text-muted-foreground">{{ network.state }}</span><ChevronRight />
              </Button>
            </template>
          </div>
        </DialogContent>
      </Dialog>
    </div>
    <div v-else-if="snapshotError" class="space-y-3 p-3">
      <Alert variant="destructive"><AlertDescription>{{ snapshotError }}</AlertDescription></Alert>
      <Button type="button" variant="outline" :disabled="busy" @click="retry">Retry</Button>
    </div>
    <p v-else class="loading-status p-3 text-xs text-muted-foreground" role="status">Loading chat networks…</p>
  </section>
</template>

<style scoped>
.accounts { container-type: inline-size; }
.columns {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, .7fr) minmax(0, 1.5fr) 7rem 1rem;
  align-items: center;
  gap: 1rem;
  padding-inline: .75rem;
}
.row:not(.raised) { border-radius: 0; box-shadow: none; }
.row:not(.raised) + .row:not(.raised) { border-top: 1px solid var(--border); }
.row {
  transition: margin-block 260ms var(--ease-smooth), border-radius 180ms ease-out, box-shadow 180ms ease-out;
}
.raised {
  margin: .75rem -.5rem;
  padding-inline: .5rem;
}
@container (width < 680px) {
  .columns { grid-template-columns: minmax(0, 1fr) minmax(0, .7fr) 7rem 1rem; gap: .125rem .5rem; }
  .labels .user-id { display: none; }
  .row .user-id { grid-area: 2 / 1 / auto / 3; }
}
@container (width < 480px) {
  .columns { grid-template-columns: minmax(0, 1fr) auto 1rem; padding-inline: .5rem; gap: .25rem .5rem; }
  .labels { display: none; }
  .platform { grid-area: 2 / 1; font-size: .75rem; color: var(--muted-foreground); }
  .row .user-id { grid-area: 3 / 1 / auto / -1; }
  .status { grid-area: 1 / 2 / 3; }
  .chevron { grid-area: 1 / 3 / 3; }
}
</style>

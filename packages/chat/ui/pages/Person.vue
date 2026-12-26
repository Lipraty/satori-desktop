<script setup lang="ts">
import { RefreshCw, Search, UserPlus } from '@lucide/vue'
import { Alert, AlertDescription, Button, Card, Input, NativeSelect, NativeSelectOption, Tabs, TabsContent, TabsList, TabsTrigger, useNavigation, usePages } from '@satoriapp/ui'
import { computed, onScopeDispose, ref, shallowReactive, watch } from 'vue'
import { Universal } from '@satoriapp/protocol'
import { accountLabel, displayName, loginKey, type ConversationTarget } from '../../shared/protocol.ts'
import ChatAvatar from '../components/ChatAvatar.vue'
import PersonGroup from '../components/PersonGroup.vue'
import PlatformBadge from '../components/PlatformBadge.vue'
import { useDirectoryPage } from '../composables/useDirectoryPage.ts'
import { useIM } from '../composables/useIM.ts'
import { useLogins } from '../composables/useLogins.ts'

interface ContactSource {
  status: Universal.Status
  friends: Universal.Friend[]
  loading: boolean
  error: string
  cancel?: () => void
}

interface Contact {
  key: string
  login: Universal.Login
  user: Universal.User
  name: string
}

const im = useIM()
const navigate = useNavigation()
const pages = usePages()
const chatPage = computed(() => pages.value.find(page => page.id === 'chat'))
const { logins: identities, loginError, retry } = useLogins(im)
const logins = computed(() => loginError.value ? undefined : identities.value)
const sources = shallowReactive(new Map<string, ContactSource>())
const directory = ref<'contacts' | 'groups'>('contacts')
const search = ref('')
watch(directory, () => { search.value = '' }, { flush: 'sync' })
const adapter = ref<string | null>(null)
const selectedKey = ref('')
const opening = ref(false)
const openError = ref('')
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
let disposed = false
let openingCall: { cancel(): void } | undefined

const groupAccounts = computed(() => (logins.value ?? []).filter(login => login.features?.includes('guild.list')))
const groupAccountId = ref<string>()
const groupId = ref<string>()
watch(groupAccounts, next => {
  if (!next.some(login => loginKey(login) === groupAccountId.value)) groupAccountId.value = next[0] && loginKey(next[0])
}, { immediate: true, flush: 'sync' })
watch(groupAccountId, () => { groupId.value = undefined }, { flush: 'sync' })
const groupLogin = computed(() => groupAccounts.value.find(login => loginKey(login) === groupAccountId.value))
const groupScope = computed(() => {
  const login = groupLogin.value
  if (login && directory.value === 'groups') return JSON.stringify([loginKey(login), login.status])
})
const { items: groups, loading: loadingGroups, error: groupError, hasMore: moreGroups, load: loadGroups } = useDirectoryPage<Universal.Guild>(
  () => groupScope.value,
  next => im.login(groupLogin.value!).getGuildList(next),
  guild => guild.id,
)
const visibleGroups = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  return groupLogin.value
    ? groups.value.filter(guild => !query || (guild.name || guild.id).toLocaleLowerCase().includes(query)) : []
})
const selectedGroup = computed(() => visibleGroups.value.find(guild => guild.id === groupId.value) ?? visibleGroups.value[0])

function openGroupChannel(target: ConversationTarget) {
  if (chatPage.value) navigate(chatPage.value.path, { target })
}

const connections = computed(() => {
  const adapters = new Set((logins.value ?? []).map(login => login.adapter))
  return [...adapters].map(id => ({ id, label: id })).sort((a, b) => collator.compare(a.label, b.label))
})
const visibleLogins = computed(() => (logins.value ?? []).filter(login =>
  adapter.value === null || login.adapter === adapter.value,
))
const contactLogins = computed(() => visibleLogins.value.filter(login => sources.has(loginKey(login))))
const loading = computed(() => contactLogins.value.some(login => sources.get(loginKey(login))?.loading))
const loadErrors = computed(() => contactLogins.value.flatMap(login => {
  const error = sources.get(loginKey(login))?.error
  return error ? [{ login, error }] : []
}))
const contacts = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  const result: Contact[] = []
  for (const login of contactLogins.value) {
    for (const friend of sources.get(loginKey(login))?.friends ?? []) {
      const user = friend.user
      if (!user?.id) continue
      const name = friend.nick || displayName(user)
      if (query && !name.toLocaleLowerCase().includes(query) && !user.id.toLocaleLowerCase().includes(query)) continue
      result.push({ key: JSON.stringify([loginKey(login), user.id]), login, user, name })
    }
  }
  return result.sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.key, b.key))
})
const selected = computed(() => contacts.value.find(contact => contact.key === selectedKey.value) ?? contacts.value[0])
const canOpenContact = computed(() => !!chatPage.value && selected.value?.login.status === Universal.Status.ONLINE
  && selected.value.login.features.includes('user.channel.create'))
watch(() => selected.value?.key, () => { openError.value = '' })

function acceptLogins(next: readonly Universal.Login[]) {
  if (adapter.value !== null && !next.some(login => login.adapter === adapter.value)) adapter.value = null
  const eligible = next.filter(login => login.features.includes('friend.list'))
  const byId = new Map(eligible.map(login => [loginKey(login), login]))
  for (const [id, source] of sources) {
    const login = byId.get(id)
    if (!login || source.status !== login.status) {
      source.cancel?.()
      sources.delete(id)
    }
  }
  for (const [id, login] of byId) {
    if (sources.has(id)) continue
    sources.set(id, shallowReactive<ContactSource>({ status: login.status, friends: [], loading: false, error: '' }))
    void loadFriends(login)
  }
}

function refreshContacts() {
  for (const login of contactLogins.value) void loadFriends(login)
}

watch(directory, value => {
  if (value !== 'contacts') return
  for (const login of contactLogins.value) {
    if (!sources.get(loginKey(login))?.friends.length) void loadFriends(login)
  }
})

async function loadFriends(login: Universal.Login) {
  const id = loginKey(login)
  const source = sources.get(id)
  if (!source || source.loading) return
  source.loading = true
  source.error = ''
  let next: string | undefined
  const friends = new Map<string, Universal.Friend>()
  const cursors = new Set<string>()
  try {
    do {
      const call = im.login(login).getFriendList(next)
      source.cancel = () => call.cancel()
      const page = await call
      if (disposed || sources.get(id) !== source) return
      for (const friend of page.data) {
        const id = friend.user?.id
        if (id) friends.set(id, friend)
      }
      next = page.next
      if (next && cursors.has(next)) throw new Error('Contact pagination did not advance.')
      if (next) cursors.add(next)
    } while (next)
    source.friends = [...friends.values()]
  } catch (cause) {
    source.error = cause instanceof Error ? cause.message : String(cause)
  } finally {
    source.cancel = undefined
    source.loading = false
  }
}

async function openConversation(contact: Contact) {
  if (opening.value || !canOpenContact.value) return
  selectedKey.value = contact.key
  const id = loginKey(contact.login)
  const source = sources.get(id)
  opening.value = true
  openError.value = ''
  try {
    const call = im.login(contact.login).createDirectChannel(contact.user.id)
    openingCall = call
    const channel = await call
    if (disposed || directory.value !== 'contacts' || selected.value?.key !== contact.key || sources.get(id) !== source) return
    if (!chatPage.value) {
      openError.value = 'The chat page is no longer available.'
      return
    }
    navigate(chatPage.value.path, { target: { login: contact.login, channel, user: contact.user } satisfies ConversationTarget })
  } catch (cause) {
    if (!disposed && selected.value?.key === contact.key && sources.get(id) === source)
      openError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    openingCall = undefined
    if (!disposed) opening.value = false
  }
}

watch(logins, next => acceptLogins(next ?? []), { immediate: true, flush: 'sync' })
onScopeDispose(() => {
  disposed = true
  openingCall?.cancel()
  for (const source of sources.values()) source.cancel?.()
})
</script>

<template>
  <section class="panel grid h-full grid-cols-[260px_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] max-[760px]:grid-cols-[minmax(148px,32%)_minmax(0,1fr)] max-[565px]:grid-cols-1 max-[565px]:grid-rows-[auto_minmax(150px,32%)_minmax(0,1fr)]" aria-labelledby="person-title">
    <header class="panel-header col-span-full grid grid-cols-[1fr_min(40%,24rem)_1fr] max-[565px]:gap-1 max-[565px]:px-2">
      <h2 id="person-title" class="panel-title truncate max-[565px]:text-base">My Person</h2>
      <div class="relative">
        <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input v-model="search" type="search" class="pl-9" :aria-label="`Search ${directory}`" placeholder="Search" />
      </div>
      <div class="flex max-w-full min-w-0 items-center justify-self-end gap-1">
        <span class="slot-actions">
          <sad-slot name="person.header" />
        </span>
        <span class="shrink-0" title="Adding friends is not supported yet.">
          <Button type="button" variant="outline" size="icon-sm" aria-label="Add friend" disabled><UserPlus /></Button>
        </span>
      </div>
    </header>
    <Tabs v-model="directory" as="nav" class="min-h-0 min-w-0 gap-0 border-r max-[565px]:border-r-0 max-[565px]:border-b" aria-label="Directory">
      <header class="grid shrink-0 gap-3 border-b p-3 max-[760px]:p-1.5">
        <TabsList variant="line" class="w-full" aria-label="Directory">
          <TabsTrigger value="contacts" class="min-w-0 flex-1 data-active:text-primary">Contacts</TabsTrigger>
          <TabsTrigger value="groups" class="min-w-0 flex-1 data-active:text-primary">Groups</TabsTrigger>
        </TabsList>
        <div v-if="directory === 'contacts'" class="flex min-w-0 items-center gap-1">
          <NativeSelect :model-value="adapter" class="min-w-0 flex-1" aria-label="Filter connections"
            @update:model-value="adapter = $event === null ? null : String($event)">
            <NativeSelectOption :value="null">All</NativeSelectOption>
            <NativeSelectOption v-for="connection in connections" :key="connection.id" :value="connection.id">{{ connection.label }}</NativeSelectOption>
          </NativeSelect>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Refresh contacts" title="Refresh contacts"
            :disabled="loading || !contactLogins.length" @click="refreshContacts">
            <RefreshCw :class="{ 'motion-safe:animate-spin [animation-delay:150ms]': loading }" />
          </Button>
        </div>
        <NativeSelect v-else :model-value="groupAccountId" class="w-full min-w-0" aria-label="Group account" :disabled="!groupAccounts.length"
          @update:model-value="groupAccountId = String($event)">
          <NativeSelectOption v-for="login in groupAccounts" :key="loginKey(login)" :value="loginKey(login)">
            {{ accountLabel(login) }}
          </NativeSelectOption>
        </NativeSelect>
      </header>
      <div class="min-h-0 flex-1 overflow-auto p-2">
        <TabsContent value="groups">
          <Button
            v-for="guild in visibleGroups" :key="guild.id" type="button" variant="ghost"
            class="h-auto min-h-14 w-full justify-start gap-2.5 rounded-lg p-2 text-left aria-current:bg-accent aria-current:text-accent-foreground"
            :aria-current="guild.id === selectedGroup?.id ? 'true' : undefined" @click="groupId = guild.id"
          >
            <span v-if="groupLogin" class="relative block shrink-0">
              <ChatAvatar class="size-10 font-semibold" :name="guild.name || guild.id" :avatar="guild.avatar" :login="groupLogin" :guild="guild" />
              <PlatformBadge :platform="groupLogin.platform!" />
            </span>
            <strong class="min-w-0 flex-1 truncate text-left font-medium">{{ guild.name || guild.id }}</strong>
            <span v-if="groupLogin" class="slot-badge" inert>
              <sad-slot name="person.guild.badge" :login="groupLogin" :guild="guild" />
            </span>
          </Button>
          <p v-if="loadingGroups" class="loading-status m-2 text-xs text-muted-foreground" role="status">Loading groups…</p>
          <Alert v-else-if="groupError" variant="destructive" class="m-2 w-auto [overflow-wrap:anywhere]">
            <AlertDescription class="text-xs">{{ groupError }}</AlertDescription>
          </Alert>
          <p v-else-if="logins && !groupAccounts.length" class="m-2 text-xs text-muted-foreground">No accounts support group browsing.</p>
          <p v-else-if="logins && !visibleGroups.length" class="m-2 text-xs text-muted-foreground">
            {{ search.trim() ? 'No matching groups.' : moreGroups ? 'No groups on this page.' : 'No joined groups.' }}
          </p>
          <div v-if="moreGroups || groupError" class="m-2">
            <Button type="button" variant="outline" size="sm" :disabled="loadingGroups" @click="loadGroups">
              {{ groupError ? 'Retry groups' : 'Load more groups' }}
            </Button>
          </div>
        </TabsContent>
        <TabsContent value="contacts">
          <Button
            v-for="contact in contacts" :key="contact.key" type="button" variant="ghost"
            class="h-auto min-h-14 w-full justify-start gap-2.5 rounded-lg p-2 text-left aria-current:bg-accent aria-current:text-accent-foreground"
            :aria-current="contact.key === selected?.key ? 'true' : undefined" @click="selectedKey = contact.key"
          >
            <span class="relative block shrink-0">
              <ChatAvatar class="size-10 font-semibold" :name="contact.name" :avatar="contact.user.avatar" :login="contact.login" :user="contact.user" />
              <PlatformBadge :platform="contact.login.platform!" />
            </span>
            <strong class="min-w-0 flex-1 truncate text-left font-medium">{{ contact.name }}</strong>
            <span class="slot-badge" inert>
              <sad-slot name="person.user.badge" :login="contact.login" :user="contact.user" />
            </span>
          </Button>
          <div v-for="{ login, error } in loadErrors" :key="loginKey(login)" class="m-2">
            <Alert variant="destructive" class="[overflow-wrap:anywhere]">
              <AlertDescription class="text-xs">Could not load contacts for {{ displayName(login.user!) }}. {{ error }}</AlertDescription>
            </Alert>
            <Button type="button" variant="outline" size="sm" class="mt-2" @click="loadFriends(login)">Retry contacts</Button>
          </div>
          <p v-if="loading" class="loading-status m-2 text-xs text-muted-foreground" role="status">Loading contacts…</p>
          <p v-else-if="logins && !contacts.length && !loadErrors.length" class="m-2 text-xs text-muted-foreground" role="status">
            {{ !contactLogins.length ? 'No accounts support contacts.' : search.trim() ? 'No matching contacts.' : 'No contacts. Refresh to check again.' }}
          </p>
        </TabsContent>
        <div v-if="loginError" class="m-2">
          <Alert variant="destructive" class="[overflow-wrap:anywhere]">
            <AlertDescription class="text-xs">Could not load connections. {{ loginError }}</AlertDescription>
          </Alert>
          <Button type="button" variant="outline" size="sm" class="mt-2" @click="retry">Retry connections</Button>
        </div>
        <p v-else-if="!logins" class="loading-status m-2 text-xs text-muted-foreground" role="status">Loading connections…</p>
      </div>
    </Tabs>

    <section class="flex min-h-0 min-w-0 bg-muted/30" :aria-label="directory === 'contacts' ? 'Contact details' : 'Group details'">
      <div class="flex min-h-0 flex-1 items-start overflow-auto p-6 max-[565px]:p-3">
        <template v-if="directory === 'groups'">
          <Card v-if="groupLogin && selectedGroup" :key="JSON.stringify([loginKey(groupLogin), selectedGroup.id])" class="content-in mx-auto w-full max-w-[480px] px-6 max-[565px]:px-4">
            <PersonGroup :login="groupLogin" :guild="selectedGroup"
              :can-open="!!chatPage" @open="openGroupChannel" />
          </Card>
          <p v-else-if="!loadingGroups" class="mx-auto text-center text-xs text-muted-foreground" role="status">Choose a group to see its channels and members.</p>
        </template>
        <Card v-else-if="selected" :key="selected.key" role="article" class="content-in m-auto w-full max-w-64 items-center gap-4 px-6 text-center max-[565px]:px-4">
          <span class="relative block shrink-0">
            <ChatAvatar class="size-20 text-2xl font-semibold" :name="selected.name" :avatar="selected.user.avatar" :login="selected.login" :user="selected.user" />
            <PlatformBadge :platform="selected.login.platform!" />
          </span>
          <h2 class="max-w-full text-xl font-semibold [overflow-wrap:anywhere]">{{ selected.name }}</h2>
          <p v-if="logins && logins.length > 1" class="text-xs text-muted-foreground">
            Send as {{ accountLabel(selected.login) }}
          </p>
          <Button type="button" class="max-w-full min-w-40" :disabled="opening || !canOpenContact" @click="openConversation(selected)">
            {{ opening ? 'Opening…' : 'Send message' }}
          </Button>
          <p v-if="!chatPage" class="max-w-full text-xs text-muted-foreground [overflow-wrap:anywhere]">The chat page is not available.</p>
          <p v-else-if="!canOpenContact" class="max-w-full text-xs text-muted-foreground">Direct chats are unavailable for this account.</p>
          <Alert v-if="openError" variant="destructive" class="[overflow-wrap:anywhere]">
            <AlertDescription class="text-xs">{{ openError }}</AlertDescription>
          </Alert>
          <div class="slot-actions max-w-full">
            <sad-slot name="person.user.actions" :login="selected.login" :user="selected.user" />
          </div>
          <div class="slot-stack w-full">
            <sad-slot name="person.user.info" :login="selected.login" :user="selected.user" />
          </div>
        </Card>
        <p v-else-if="logins && !loading" class="m-auto text-center text-xs text-muted-foreground" role="status">
          Choose a contact to start a conversation.
        </p>
      </div>
    </section>
  </section>
</template>

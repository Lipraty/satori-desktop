<script setup lang="ts">
import { resolveMedia } from '@satoriapp/element'
import { useContext, useNavigation, usePages, useRpc } from '@satoriapp/ui'
import { computed, onScopeDispose, reactive, ref, shallowReactive, shallowRef, watch } from 'vue'
import type { PersonFriend, PersonLogin } from '../../shared/protocol.ts'
import PlatformBadge from '../components/PlatformBadge.vue'

interface ContactSource {
  identity: string
  friends: PersonFriend[]
  loading: boolean
  error: string
  cancel?: () => void
}

interface Contact {
  key: string
  login: PersonLogin
  user: NonNullable<PersonFriend['user']>
  name: string
}

const ctx = useContext()
const rpc = ctx.rpc
const navigate = useNavigation()
const pages = usePages()
const chatPage = computed(() => pages.value.find(page => page.id === 'chat'))
const mediaBase = ctx.get('mediaBase') ?? '/media/internal/'
const query = shallowRef({ watch: true })
const { value: loginList, status: loginStatus, error: loginFailure } = useRpc(() => rpc.call('login.list', query.value))
const loginError = computed(() => {
  const cause = loginFailure.value
  if (cause !== undefined) return cause instanceof Error ? cause.message : String(cause)
  return loginStatus.value === 'cancelled' ? 'Host connection lost.' : ''
})
const logins = computed(() => loginError.value ? undefined : loginList.value)
const sources = shallowReactive(new Map<number, ContactSource>())
const search = ref('')
const adapter = ref<string | null>(null)
const selectedKey = ref('')
const brokenAvatars = ref(new Set<string>())
const opening = ref(false)
const openError = ref('')
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
let disposed = false
let openingCall: { cancel(): void } | undefined

const connections = computed(() => {
  const adapters = new Set((logins.value ?? []).map(login => login.adapter))
  return [...adapters].map(id => ({ id, label: id })).sort((a, b) => collator.compare(a.label, b.label))
})
const visibleLogins = computed(() => (logins.value ?? []).filter(login =>
  adapter.value === null || login.adapter === adapter.value,
))
const loading = computed(() => visibleLogins.value.some(login => sources.get(login.sn)?.loading))
const loadErrors = computed(() => visibleLogins.value.flatMap(login => {
  const error = sources.get(login.sn)?.error
  return error ? [{ sn: login.sn, label: accountName(login), error }] : []
}))
const contacts = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  const result: Contact[] = []
  for (const login of visibleLogins.value) {
    for (const friend of sources.get(login.sn)?.friends ?? []) {
      const user = friend.user
      if (!user?.id) continue
      const name = friend.nick || user.name || user.nick || user.id
      if (query && !name.toLocaleLowerCase().includes(query) && !user.id.toLocaleLowerCase().includes(query)) continue
      result.push({ key: `${login.sn}:${user.id}`, login, user, name })
    }
  }
  return result.sort((a, b) => collator.compare(a.name, b.name) || a.login.sn - b.login.sn || collator.compare(a.user.id, b.user.id))
})
const selected = computed(() => contacts.value.find(contact => contact.key === selectedKey.value) ?? contacts.value[0])
watch(() => selected.value?.key, () => { openError.value = '' })
watch(contacts, next => {
  if (!brokenAvatars.value.size) return
  const avatars = new Set(next.map(contact => contact.user.avatar))
  for (const avatar of brokenAvatars.value) if (!avatars.has(avatar)) brokenAvatars.value.delete(avatar)
})

function accountName(login: PersonLogin) {
  return login.user?.name || login.user?.id || `${login.platform} #${login.sn}`
}

function identity(login: PersonLogin) {
  return JSON.stringify([login.platform, login.user?.id, login.adapter])
}

function acceptLogins(next: readonly PersonLogin[]) {
  if (adapter.value !== null && !next.some(login => login.adapter === adapter.value)) adapter.value = null
  const eligible = next.filter(login => login.status === 1 && login.features.includes('friend.list'))
  for (const [sn, source] of sources) {
    const login = eligible.find(item => item.sn === sn)
    if (!login || source.identity !== identity(login)) {
      source.cancel?.()
      sources.delete(sn)
    }
  }
  for (const login of eligible) {
    if (sources.has(login.sn)) continue
    const source = reactive<ContactSource>({ identity: identity(login), friends: [], loading: true, error: '' })
    sources.set(login.sn, source)
    void loadFriends(login, source)
  }
}

async function loadFriends(login: PersonLogin, source: ContactSource) {
  let next: string | undefined
  const seen = new Set<string>()
  const cursors = new Set<string>()
  try {
    do {
      const call = rpc.call('friend.list', { login: { sn: login.sn }, body: next === undefined ? {} : { next } })
      source.cancel = () => call.cancel()
      const page = await call
      source.cancel = undefined
      if (disposed || sources.get(login.sn) !== source) return
      for (const friend of page.data) {
        const id = friend.user?.id
        if (!id || seen.has(id)) continue
        seen.add(id)
        source.friends.push(friend)
      }
      next = page.next
      if (next && cursors.has(next)) throw new Error('Contact pagination did not advance.')
      if (next) cursors.add(next)
    } while (next)
  } catch (cause) {
    if (!disposed && sources.get(login.sn) === source)
      source.error = cause instanceof Error ? cause.message : String(cause)
  } finally {
    source.cancel = undefined
    if (!disposed && sources.get(login.sn) === source) source.loading = false
  }
}

function retryFriends(sn: number) {
  const login = logins.value?.find(item => item.sn === sn && item.status === 1 && item.features.includes('friend.list'))
  if (!login) return
  sources.get(sn)?.cancel?.()
  const source = reactive<ContactSource>({ identity: identity(login), friends: [], loading: true, error: '' })
  sources.set(sn, source)
  void loadFriends(login, source)
}

function initials(name: string) {
  const match = /^\s*(\S)\S*(?:\s+(\S))?/u.exec(name)
  return match ? (match[1] + (match[2] ?? '')).toLocaleUpperCase() : '#'
}

function avatarUrl(avatar?: string) {
  if (!avatar || brokenAvatars.value.has(avatar)) return
  return resolveMedia(avatar, mediaBase)
}

async function openConversation(contact: Contact) {
  if (opening.value || !chatPage.value) return
  selectedKey.value = contact.key
  const source = sources.get(contact.login.sn)
  opening.value = true
  openError.value = ''
  try {
    const call = rpc.call('user.channel.create', {
      login: { sn: contact.login.sn }, body: { user_id: contact.user.id },
    })
    openingCall = call
    const result = await call
    if (disposed || selected.value?.key !== contact.key || sources.get(contact.login.sn) !== source) return
    if (!chatPage.value) {
      openError.value = 'The chat page is no longer available.'
      return
    }
    navigate(chatPage.value.path, { conversationId: result.conversation_id })
  } catch (cause) {
    if (!disposed && selected.value?.key === contact.key && sources.get(contact.login.sn) === source)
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
  <div class="person">
    <nav class="fluent-panel contacts" aria-label="Contacts">
      <header class="contacts-toolbar">
        <input v-model="search" class="fluent-input" type="search" aria-label="Search contacts" placeholder="Search">
        <select v-model="adapter" class="fluent-input connection-filter" aria-label="Filter connections">
          <option :value="null">All</option>
          <option v-for="connection in connections" :key="connection.id ?? ''" :value="connection.id">{{ connection.label }}</option>
        </select>
      </header>
      <div class="contact-list">
        <button
          v-for="contact in contacts" :key="contact.key" type="button" class="contact-row"
          :aria-current="contact.key === selected?.key ? 'true' : undefined" @click="selectedKey = contact.key"
        >
          <span class="avatar-wrap">
            <span class="avatar" aria-hidden="true">
              <img v-if="avatarUrl(contact.user.avatar)" :src="avatarUrl(contact.user.avatar)" alt="" @error="contact.user.avatar && brokenAvatars.add(contact.user.avatar)">
              <template v-else>{{ initials(contact.name) }}</template>
            </span>
            <PlatformBadge :platform="contact.login.platform ?? ''" />
          </span>
          <strong class="contact-name">{{ contact.name }}</strong>
        </button>
        <div v-if="loginError" class="list-message">
          <p class="fluent-alert" role="alert">Could not load connections. {{ loginError }}</p>
          <button type="button" class="fluent-button" @click="query = { watch: true }">Retry connections</button>
        </div>
        <p v-else-if="!logins" class="list-message fluent-caption" role="status">Loading connections…</p>
        <div v-for="failure in loadErrors" :key="failure.sn" class="list-message">
          <p class="fluent-alert" role="alert">Could not load contacts for {{ failure.label }}. {{ failure.error }}</p>
          <button type="button" class="fluent-button" @click="retryFriends(failure.sn)">Retry contacts</button>
        </div>
        <p v-if="loading" class="list-message fluent-caption" role="status">Loading contacts…</p>
        <p v-else-if="logins && !contacts.length && !loadErrors.length" class="list-message fluent-caption" role="status">
          {{ search.trim() || adapter !== null ? 'No matching contacts.' : 'No contacts available from online connections.' }}
        </p>
      </div>
    </nav>

    <section class="fluent-panel person-workspace" aria-label="Contact details">
      <article v-if="selected" class="contact-card">
        <span class="avatar-wrap card-avatar-wrap">
          <span class="avatar card-avatar" aria-hidden="true">
            <img v-if="avatarUrl(selected.user.avatar)" :src="avatarUrl(selected.user.avatar)" alt="" @error="selected.user.avatar && brokenAvatars.add(selected.user.avatar)">
            <template v-else>{{ initials(selected.name) }}</template>
          </span>
          <PlatformBadge :platform="selected.login.platform ?? ''" />
        </span>
        <h2>{{ selected.name }}</h2>
        <button type="button" class="fluent-button fluent-button--brand message-button" :disabled="opening || !chatPage" @click="openConversation(selected)">
          {{ opening ? 'Opening…' : 'Send message' }}
        </button>
        <p v-if="!chatPage" class="fluent-caption open-error">The chat page is not available.</p>
        <p v-if="openError" class="fluent-alert open-error" role="alert">{{ openError }}</p>
      </article>
      <p v-else class="fluent-caption workspace-empty" role="status">
        {{ loading || !logins && !loginError ? 'Loading contacts…' : 'Choose a contact to start a conversation.' }}
      </p>
    </section>
  </div>
</template>

<style scoped>
.person { display: grid; grid-template: minmax(0, 1fr) / 260px minmax(0, 1fr); gap: 5px; min-height: 0; }
.contacts-toolbar { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; padding: 10px 8px; border-block-end: 1px solid var(--colorNeutralStroke2); }
.contacts-toolbar input, .connection-filter { width: 100%; }
.connection-filter { color: var(--colorNeutralForeground2); }
.contact-list { min-height: 0; padding: 8px; overflow: auto; }
.contact-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 56px;
  padding: 8px;
  border: 0;
  border-radius: var(--borderRadiusLarge);
  background: transparent;
  text-align: start;
  transition: background-color var(--durationFast) var(--curveEasyEase);
}
.contact-row:hover { background: var(--colorNeutralBackgroundHover); }
.contact-row[aria-current] { background: var(--colorNeutralBackgroundSelected); }
.avatar-wrap { position: relative; display: block; flex: 0 0 40px; }
.avatar {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  overflow: hidden;
  border-radius: 50%;
  background: var(--colorBrandBackground2);
  color: var(--colorBrandForeground1);
  font-size: var(--fontSizeBase200);
  font-weight: var(--fontWeightSemibold);
}
.avatar img { width: 100%; height: 100%; object-fit: cover; }
.contact-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--fontWeightSemibold); }
.list-message { margin: 8px; overflow-wrap: anywhere; }
.person-workspace {
  display: grid;
  place-items: center;
  padding: 24px;
  overflow: auto;
  background: radial-gradient(ellipse at center, color-mix(in srgb, var(--brandAccent) 10%, transparent), transparent 65%), var(--colorNeutralBackground2);
}
.contact-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: min(100%, 256px);
  padding: 32px 24px;
  border: 1px solid var(--colorNeutralStroke2);
  border-radius: var(--borderRadiusLarge);
  background: var(--colorNeutralBackground1);
  box-shadow: var(--shadow1);
  text-align: center;
}
.card-avatar-wrap { flex: none; }
.card-avatar { width: 80px; height: 80px; font-size: var(--fontSizeBase600); line-height: var(--lineHeightBase600); }
.contact-card h2 { max-width: 100%; margin: 16px 0 20px; overflow-wrap: anywhere; font-size: var(--fontSizeBase500); line-height: var(--lineHeightBase500); }
.message-button { min-width: 160px; max-width: 100%; }
.open-error { max-width: 100%; margin: 12px 0 0; overflow-wrap: anywhere; }
.workspace-empty { margin: 0; text-align: center; }
@media (max-width: 760px) {
  .person { grid-template-columns: minmax(148px, 32%) minmax(0, 1fr); }
}
@media (max-width: 565px) {
  .person { grid-template: minmax(150px, 32%) minmax(0, 1fr) / minmax(0, 1fr); }
  .contacts-toolbar { gap: 6px; padding: 6px; }
  .person-workspace { padding: 12px; }
  .contact-card { padding: 20px 16px; }
}
</style>

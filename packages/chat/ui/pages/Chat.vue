<script setup lang="ts">
import { parseMessageContent, type Element } from '@satoriapp/element'
import { useContext, useElements } from '@satoriapp/ui'
import { ContextMenuContent, ContextMenuItem, ContextMenuPortal, ContextMenuRoot, ContextMenuTrigger } from 'reka-ui'
import { computed, ref, watch } from 'vue'
import MessageComposer from '../components/MessageComposer.vue'
import MessageTimeline from '../components/MessageTimeline.vue'
import NewChat from '../components/NewChat.vue'
import PlatformBadge from '../components/PlatformBadge.vue'
import { useChatSession } from '../composables/useChatSession.ts'

const props = defineProps<{ conversationId?: string }>()
const rpc = useContext().rpc
const elementContributions = useElements()

const {
  connection, channels, selectedId, selected, currentStatus, messages, hasMore, loading, messageList, draft, attachments,
  reply, sending, deleting, pinning, error, historyError, onScroll, loadOlder, send, deleteMessage, addFiles, removeFile,
  replyToMessage, clearReply, pinChannel, copyMessage, selectChannel,
} = useChatSession(rpc)
const search = ref('')
const filteredChannels = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  return channels.value.filter(channel => !query ||
    channel.name.toLocaleLowerCase().includes(query) ||
    channel.self_name.toLocaleLowerCase().includes(query) ||
    channel.platform.toLocaleLowerCase().includes(query),
  ).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) ||
    (b.last_message?.created_at ?? 0) - (a.last_message?.created_at ?? 0))
})
const previews = computed(() => new Map(channels.value.map(channel => [
  channel.conversation_id, channel.last_message ? previewText(channel.last_message.content) : 'No messages yet',
])))
const newChatOpen = ref(false)

function showChannel(id: string) {
  search.value = ''
  selectChannel(id)
}

watch(() => props.conversationId, id => { if (id) showChannel(id) }, { immediate: true })

const statusLabels = { unconfigured: 'Not configured', connecting: 'Connecting', ready: 'Connected', offline: 'Offline' }
const statusTones = { unconfigured: undefined, connecting: 'warning', ready: 'success', offline: 'danger' }

const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
function sameDay(first: Date, second: Date) {
  return first.getFullYear() === second.getFullYear() && first.getMonth() === second.getMonth() && first.getDate() === second.getDate()
}
function channelDate(timestamp: number) {
  const date = new Date(timestamp)
  const today = new Date()
  if (sameDay(date, today)) return timeFormat.format(date)
  today.setDate(today.getDate() - 1)
  return sameDay(date, today) ? 'Yesterday' : dateFormat.format(date)
}

function text(value: unknown) { return typeof value === 'string' ? value : '' }
function elementsText(elements: Element[]): string {
  return elements.map(({ type, attrs, children }) => {
    switch (type) {
      case 'text': return text(attrs.content)
      case 'br': return '\n'
      case 'p': return elementsText(children) + '\n'
      case 'at': return '@' + (attrs.type === 'all' || attrs.id === 'all' ? 'all' : text(attrs.name) || text(attrs.id) || 'unknown')
      case 'img': return '[Image]'
      case 'audio': return '[Audio]'
      case 'video': return '[Video]'
      case 'file': return '[File]'
      case 'quote': return children.length ? elementsText(children) : text(attrs.content) || text(attrs.text) || '[Quote]'
      case 'a': return children.length ? elementsText(children) : text(attrs.href) || '[Link]'
      default: return elementContributions.get(type)?.preview?.(attrs) ?? (children.length ? elementsText(children) : `[${type}]`)
    }
  }).join('')
}
function messageText(content: string) { return elementsText(parseMessageContent(content)) }
function previewText(content: string) { return messageText(content).replace(/\s+/g, ' ').trim() }

function initials(name: string) {
  const match = /^\s*(\S)\S*(?:\s+(\S))?/u.exec(name)
  return match ? (match[1] + (match[2] ?? '')).toLocaleUpperCase() : '#'
}

</script>

<template>
  <div class="chat">
    <nav class="fluent-panel channels" aria-label="Chats">
      <header class="fluent-panel-header channel-toolbar">
        <input v-model="search" class="fluent-input channel-search" type="search" aria-label="Search chats" placeholder="Search">
        <button
          type="button" class="fluent-button new-chat-button"
          aria-label="New chat" title="New chat" aria-haspopup="dialog" @click="newChatOpen = true"
        ><span aria-hidden="true">+</span></button>
      </header>
      <div class="channel-list">
        <template v-for="(channel, index) in filteredChannels" :key="channel.conversation_id">
          <h3 v-if="channel.pinned && index === 0" class="channel-group fluent-caption">Pinned</h3>
          <h3 v-else-if="!channel.pinned && index > 0 && filteredChannels[index - 1].pinned" class="channel-group fluent-caption">Chats</h3>
          <ContextMenuRoot>
            <ContextMenuTrigger as-child>
              <button
                class="channel-row" type="button" :aria-current="channel.conversation_id === selectedId ? 'true' : undefined"
                @click="selectChannel(channel.conversation_id)"
              >
                <span class="avatar-wrap">
                  <span class="avatar" aria-hidden="true">{{ initials(channel.name) }}</span>
                  <PlatformBadge :platform="channel.platform" />
                </span>
                <span class="channel-details">
                  <span class="channel-top">
                    <strong>{{ channel.name }}</strong>
                    <time v-if="channel.last_message" :datetime="new Date(channel.last_message.created_at).toISOString()">
                      {{ channelDate(channel.last_message.created_at) }}
                    </time>
                  </span>
                  <span class="channel-bottom">
                    <span class="channel-preview">{{ previews.get(channel.conversation_id) }}</span>
                    <span
                      v-if="(channel.unread_count ?? 0) > 0" class="fluent-badge unread-badge"
                      :aria-label="`${channel.unread_count} unread messages`"
                    >{{ (channel.unread_count ?? 0) > 99 ? '99+' : channel.unread_count }}</span>
                  </span>
                  <span class="fluent-visually-hidden">{{ channel.self_name }} · {{ channel.platform }}</span>
                </span>
              </button>
            </ContextMenuTrigger>
            <ContextMenuPortal to=".satori-shell">
              <ContextMenuContent class="context-menu">
                <ContextMenuItem class="context-item" :disabled="pinning.has(channel.conversation_id)" @select="pinChannel(channel)">
                  {{ channel.pinned ? 'Unpin conversation' : 'Pin conversation' }}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenuPortal>
          </ContextMenuRoot>
        </template>
        <p v-if="connection && !channels.length" class="fluent-caption channel-empty">No known channels.</p>
        <p v-else-if="channels.length && !filteredChannels.length" class="fluent-caption channel-empty" role="status">No matching chats.</p>
      </div>
    </nav>
    <NewChat v-if="newChatOpen" @created="showChannel" @close="newChatOpen = false" />

    <section class="fluent-panel conversation" aria-labelledby="conversation-title">
      <header class="fluent-panel-header conversation-header">
        <div class="conversation-heading">
          <h2 id="conversation-title" class="fluent-panel-title" :title="selected?.name">{{ selected?.name ?? 'Messages' }}</h2>
          <p v-if="selected" class="fluent-caption">{{ selected.self_name }} · {{ selected.platform }}</p>
          <p v-else-if="connection?.account" class="fluent-caption">{{ connection.account.name }} · {{ connection.account.platform }}</p>
        </div>
        <div class="conversation-actions">
          <span class="fluent-badge" role="status" :data-tone="statusTones[currentStatus]">{{ statusLabels[currentStatus] }}</span>
        </div>
      </header>

      <div ref="messageList" class="message-scroll" @scroll.passive="onScroll">
        <p v-if="currentStatus === 'unconfigured'" class="fluent-caption stream-note" role="status">
          No account connected. Connect an account to start chatting.
        </p>
        <template v-if="selected">
          <div v-if="hasMore" class="older">
            <button type="button" class="fluent-button" :disabled="loading" @click="loadOlder">
              {{ historyError ? 'Retry history' : 'Load older' }}
            </button>
          </div>
          <p v-if="loading && !messages.length" class="fluent-caption stream-note" role="status">Loading messages…</p>
          <p v-else-if="!messages.length && !historyError" class="fluent-caption stream-note">No messages yet.</p>
          <MessageTimeline
            :messages="messages" :self-id="selected.self_id" :group-chat="selected.kind === 'guild'" :deleting="deleting"
            :can-delete="selected.can_delete"
            @copy="copyMessage(messageText($event.content))" @reply="replyToMessage($event, previewText($event.content))" @delete="deleteMessage"
          />
        </template>
        <p v-else-if="channels.length" class="fluent-caption stream-note">Choose a channel to see its messages.</p>
      </div>

      <p v-if="historyError" class="fluent-alert conversation-error" role="alert">{{ historyError }}</p>
      <p v-if="error" class="fluent-alert conversation-error" role="alert">{{ error }}</p>
      <MessageComposer
        v-if="selected" v-model="draft" :attachments="attachments" :reply="reply"
        :busy="sending" :disabled="currentStatus !== 'ready'"
        @add-files="addFiles" @remove-file="removeFile" @clear-reply="clearReply" @send="send"
      >
        <template #tools><sad-slot name="composer.toolbar" :conversation="selected" /></template>
      </MessageComposer>
    </section>
  </div>
</template>

<style scoped>
.chat { display: grid; grid-template: minmax(0, 1fr) / 260px minmax(0, 1fr); gap: 5px; }
.channel-toolbar { height: 52px; gap: 8px; padding-inline: 8px; }
.channel-search { flex: 1; width: 0; }
.new-chat-button { flex: none; width: 32px; height: 32px; padding: 0; font-size: 22px; line-height: 1; }
.channel-list { min-height: 0; padding: 8px; overflow: auto; }
.channel-group { margin: 8px 8px 4px; font-weight: var(--fontWeightSemibold); }
.channel-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 64px;
  padding: 8px;
  border: 0;
  border-radius: var(--borderRadiusLarge);
  background: transparent;
  text-align: start;
  transition: background-color var(--durationFast) var(--curveEasyEase);
}
.channel-row:hover { background: var(--colorNeutralBackgroundHover); }
.channel-row[aria-current] { background: var(--colorNeutralBackgroundSelected); }
.avatar-wrap { position: relative; flex: 0 0 40px; }
.avatar {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--colorBrandBackground2);
  color: var(--colorBrandForeground1);
  font-size: var(--fontSizeBase200);
  line-height: var(--lineHeightBase200);
  font-weight: var(--fontWeightSemibold);
}
.channel-details { display: grid; flex: 1; min-width: 0; gap: 3px; }
.channel-top, .channel-bottom { display: flex; align-items: center; gap: 6px; min-width: 0; }
.channel-top strong, .channel-preview { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.channel-top strong { flex: 1; font-weight: var(--fontWeightSemibold); }
.channel-top time, .channel-preview { color: var(--colorNeutralForeground3); font-size: var(--fontSizeBase200); line-height: var(--lineHeightBase200); }
.channel-top time { flex: none; white-space: nowrap; }
.channel-preview { flex: 1; }
.conversation-heading > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.unread-badge {
  flex: none;
  padding: 0 6px;
  background: var(--colorBrandBackground2);
  color: var(--colorBrandForeground1);
}
.unread-badge::before { content: none; }
.context-menu { z-index: 20; min-width: 170px; padding: 4px; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusLarge); background: var(--colorNeutralBackground1); box-shadow: var(--shadow1); }
.context-item { padding: 7px 10px; border-radius: var(--borderRadiusMedium); cursor: pointer; outline: none; }
.context-item[data-highlighted] { background: var(--colorNeutralBackgroundHover); }
.context-item[data-disabled] { opacity: .5; cursor: default; }
.channel-empty { margin: 8px; }

.conversation-heading { min-width: 0; }
.conversation-heading p { margin: 2px 0 0; }
.conversation-heading h2 { font-size: var(--fontSizeBase400); line-height: var(--lineHeightBase400); }
.conversation-actions { display: flex; flex: none; align-items: center; gap: 8px; }
.message-scroll {
  flex: 1;
  min-height: 0;
  padding: 12px 16px;
  overflow: auto;
  overflow-anchor: none;
}
.older, .stream-note { margin: 4px 0 12px; text-align: center; }
.stream-note { overflow-wrap: anywhere; }
.conversation-error { margin: 0 12px 8px; }

@media (max-width: 760px) {
  .chat { grid-template-columns: minmax(148px, 32%) minmax(0, 1fr); }
}
@media (max-width: 565px) {
  .chat { grid-template: minmax(86px, 25%) minmax(0, 1fr) / minmax(0, 1fr); }
  .channel-toolbar { height: 40px; gap: 6px; padding-inline: 6px; }
  .conversation-header { gap: 6px; padding-inline: 8px; }
  .conversation-actions { flex-wrap: wrap; justify-content: end; gap: 4px; max-width: 50%; }
  .conversation-actions .fluent-button {
    min-height: 26px;
    padding-inline: 6px;
    font-size: var(--fontSizeBase200);
    line-height: var(--lineHeightBase200);
  }
  .message-scroll { padding-inline: 8px; }
}
</style>

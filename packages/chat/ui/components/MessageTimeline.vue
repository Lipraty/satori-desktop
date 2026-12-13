<script setup lang="ts">
import { resolveMedia } from '@satoriapp/element'
import MessageContent from '@satoriapp/element/browser'
import type { ChatMessage } from '../../shared/protocol.ts'
import { useContext } from '@satoriapp/ui'
import { ContextMenuContent, ContextMenuItem, ContextMenuPortal, ContextMenuRoot, ContextMenuTrigger } from 'reka-ui'
import { ref, watch } from 'vue'
import type { TimelineMessage } from '../composables/useChatTimeline.ts'

const props = defineProps<{
  messages: readonly TimelineMessage[]
  selfId: string
  groupChat: boolean
  canDelete: boolean
  deleting: ReadonlySet<string>
  portalTarget?: HTMLElement
}>()
const emit = defineEmits<{ copy: [message: ChatMessage], reply: [message: ChatMessage], delete: [message: ChatMessage, local: boolean], dismiss: [pendingId: string] }>()
const mediaBase = useContext().get('mediaBase') ?? '/media/internal/'
const brokenAvatars = ref(new Set<string>())
watch(() => props.messages.map(message => message.user.avatar), avatars => {
  for (const avatar of brokenAvatars.value) if (!avatars.includes(avatar)) brokenAvatars.value.delete(avatar)
})
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const fiveMinutes = 5 * 60 * 1000

function sameDay(first: number, second: number) {
  const a = new Date(first), b = new Date(second)
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

function sameGroup(first?: TimelineMessage, second?: TimelineMessage) {
  if (!first || !second || first.user.id !== second.user.id) return false
  const gap = second.created_at - first.created_at
  return gap >= 0 && gap < fiveMinutes && sameDay(first.created_at, second.created_at)
}

function startsDay(index: number) {
  const current = props.messages[index].created_at
  const previous = props.messages[index - 1]?.created_at
  return previous === undefined || !sameDay(previous, current)
}

function dayLabel(timestamp: number) {
  const today = new Date()
  if (sameDay(timestamp, today.getTime())) return 'Today'
  today.setDate(today.getDate() - 1)
  return sameDay(timestamp, today.getTime()) ? 'Yesterday' : dateFormat.format(timestamp)
}

function initials(name: string) {
  const match = /^\s*(\S)\S*(?:\s+(\S))?/u.exec(name)
  return match ? (match[1] + (match[2] ?? '')).toLocaleUpperCase() : '#'
}

function avatarUrl(avatar?: string) {
  if (!avatar || brokenAvatars.value.has(avatar)) return
  return resolveMedia(avatar, mediaBase)
}
</script>

<template>
  <ol class="messages" aria-label="Messages" aria-live="polite">
    <li
      v-for="(message, index) in messages" :key="'pending_id' in message ? `pending:${message.pending_id}` : message.uid" class="message-row"
      :class="{ outgoing: message.user.id === selfId, 'group-start': !sameGroup(messages[index - 1], message), 'group-end': !sameGroup(message, messages[index + 1]) }"
    >
      <time
        v-if="startsDay(index)" class="day-separator"
        :datetime="new Date(message.created_at).toISOString()"
      >{{ dayLabel(message.created_at) }}</time>
      <div class="message-line">
        <span v-if="message.user.id !== selfId" class="avatar-slot" aria-hidden="true">
          <span v-if="!sameGroup(message, messages[index + 1])" class="avatar">
            <img
              v-if="avatarUrl(message.user.avatar)" :src="avatarUrl(message.user.avatar)" alt=""
              @error="message.user.avatar && brokenAvatars.add(message.user.avatar)"
            >
            <template v-else>{{ initials(message.user.name || message.user.id) }}</template>
          </span>
        </span>
        <div v-if="'pending_id' in message" class="message-bubble" :class="{ failed: message.error !== undefined }">
          <MessageContent v-if="message.content" :content="message.content" />
          <ul v-if="message.attachments?.length" class="temporary-attachments">
            <li v-for="(name, attachmentIndex) in message.attachments" :key="attachmentIndex">{{ name }}</li>
          </ul>
          <p v-if="message.error !== undefined" class="send-error" role="alert">
            <span aria-hidden="true">!</span> Send not confirmed: {{ message.error }}
            <button type="button" class="fluent-button" @click="emit('dismiss', message.pending_id)">Dismiss</button>
          </p>
          <p v-else-if="message.user.id === selfId" class="fluent-caption send-status" role="status">Sending…</p>
        </div>
        <ContextMenuRoot v-else>
          <ContextMenuTrigger as-child>
            <div class="message-bubble" tabindex="0" role="group" :aria-label="`Message from ${message.user.name || message.user.id}`">
              <strong v-if="groupChat && message.user.id !== selfId && !sameGroup(messages[index - 1], message)" class="message-author">{{ message.user.name || message.user.id }}</strong>
              <div class="bubble-content">
                <MessageContent class="message-body" :content="message.content" />
                <time class="message-time" :datetime="new Date(message.created_at).toISOString()">
                  {{ timeFormat.format(message.created_at) }}
                </time>
              </div>
            </div>
          </ContextMenuTrigger>
          <ContextMenuPortal :to="portalTarget">
            <ContextMenuContent class="context-menu">
              <ContextMenuItem class="context-item" @select="emit('copy', message)">Copy</ContextMenuItem>
              <ContextMenuItem class="context-item" @select="emit('reply', message)">Reply</ContextMenuItem>
              <sad-slot name="message.menu" :message="message" />
              <ContextMenuItem class="context-item remove-item" :disabled="deleting.has(message.uid)" @select="emit('delete', message, !canDelete)">
                {{ canDelete ? 'Delete' : 'Hide from history' }}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenuPortal>
        </ContextMenuRoot>
      </div>
    </li>
  </ol>
</template>

<style scoped>
.messages { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
.message-row.group-start:not(:first-child) { margin-block-start: 8px; }
.day-separator {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0 12px;
  color: var(--colorNeutralForeground3);
  font-size: var(--fontSizeBase200);
  line-height: var(--lineHeightBase200);
}
.day-separator::before, .day-separator::after { content: ''; flex: 1; height: 1px; background: var(--colorNeutralStroke2); }
.message-line { display: flex; align-items: end; gap: 8px; }
.outgoing .message-line { flex-direction: row-reverse; }
.avatar-slot { display: block; flex: 0 0 30px; height: 30px; }
.avatar {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  overflow: hidden;
  border-radius: 50%;
  background: var(--colorBrandBackground2);
  color: var(--colorBrandForeground1);
  font-size: var(--fontSizeBase200);
  font-weight: var(--fontWeightSemibold);
}
.avatar img { width: 100%; height: 100%; object-fit: cover; }
.message-bubble {
  min-width: 0;
  max-width: 65%;
  padding: 6px 10px;
  border: 1px solid var(--colorNeutralStroke2);
  border-radius: 12px;
  background: var(--colorNeutralBackground1);
  overflow-wrap: anywhere;
}
.group-end:not(.outgoing) .message-bubble { border-end-start-radius: 3px; }
.outgoing .message-bubble { border-color: var(--colorBrandStroke2); background: var(--colorBrandBackground2); }
.group-end.outgoing .message-bubble { border-end-end-radius: 3px; }
.message-author { display: block; color: var(--colorBrandForeground1); font-size: var(--fontSizeBase200); font-weight: var(--fontWeightSemibold); }
.bubble-content { display: flex; align-items: end; gap: 12px; }
.message-body { min-width: 0; }
.message-time { flex: none; color: var(--colorNeutralForeground3); font-size: var(--fontSizeBase200); line-height: var(--lineHeightBase200); white-space: nowrap; }
.context-menu { z-index: 20; min-width: 150px; padding: 4px; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusLarge); background: var(--colorNeutralBackground1); box-shadow: var(--shadow1); }
.context-item { padding: 7px 10px; border-radius: var(--borderRadiusMedium); cursor: pointer; outline: none; }
.context-item[data-highlighted] { background: var(--colorNeutralBackgroundHover); }
.context-item[data-disabled] { opacity: .5; cursor: default; }
.remove-item { color: var(--colorStatusDangerForeground1); }
.outgoing .message-bubble.failed { border-color: var(--colorStatusDangerForeground1); }
.send-error { margin: 4px 0 0; color: var(--colorStatusDangerForeground1); }
.send-error span { font-weight: var(--fontWeightSemibold); }
.send-status { margin: 4px 0 0; }
.temporary-attachments { margin: 4px 0 0; padding-inline-start: 20px; }
@media (max-width: 760px) { .message-bubble { max-width: calc(100% - 38px); } }
</style>

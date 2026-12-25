<script setup lang="ts">
import ChatAvatar from './ChatAvatar.vue'
import MessageBubble from './MessageBubble.vue'
import { author, messageKey } from '../../shared/protocol.ts'
import type { Universal } from '@satoriapp/protocol'
import type { Submission } from '../composables/useChatDrafts.ts'
import {
  Button, ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger,
} from '@satoriapp/ui'
import { computed } from 'vue'

const props = defineProps<{
  messages: readonly Universal.Message[]
  submissions: readonly Submission[]
  canRetry: boolean
  gaps: ReadonlySet<string>
  selfId: string
  channelId: string
  groupChat: boolean
  canDelete: boolean
  deleting: ReadonlySet<string>
}>()
const emit = defineEmits<{
  copy: [message: Universal.Message]
  retry: [id: symbol]
  dismiss: [id: symbol]
  copyPosition: [seq: string]
  locate: [seq: string]
  reply: [message: Universal.Message]
  delete: [message: Universal.Message]
}>()
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const messagesById = computed(() => {
  const result = new Map<string, Universal.Message>()
  for (const message of props.messages) if (message.id !== undefined) result.set(message.id, message)
  return result
})

function lookupMessage(id: string, channelId?: string) {
  const message = messagesById.value.get(id)
  if (!message || channelId && channelId !== props.channelId) return
  return { author: (message.user || message.member?.user) && author(message), content: message.content ?? '', seq: message.seq }
}

function sameDay(first: number, second: number) {
  const a = new Date(first), b = new Date(second)
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

const joinedAbove = computed(() => props.messages.map((message, index) => {
  const previous = props.messages[index - 1]
  return !!previous?.user && previous.user.id === message.user?.id
    && !props.gaps.has(messageKey(message)) && !startsDay(index)
}))

function startsDay(index: number) {
  const current = props.messages[index].createdAt ?? props.messages[index].timestamp
  const previous = props.messages[index - 1]?.createdAt ?? props.messages[index - 1]?.timestamp
  return current !== undefined && (previous === undefined || !sameDay(previous, current))
}

function dayLabel(timestamp: number) {
  const today = new Date()
  if (sameDay(timestamp, today.getTime())) return 'Today'
  today.setDate(today.getDate() - 1)
  return sameDay(timestamp, today.getTime()) ? 'Yesterday' : dateFormat.format(timestamp)
}

</script>

<template>
  <ol class="grid list-none gap-0.5 p-0" aria-label="Messages">
    <li
      v-for="(message, index) in messages" :key="messageKey(message)"
      :data-message-seq="message.seq"
      :class="{ 'mt-2': index > 0 && !joinedAbove[index] }"
    >
      <div v-if="gaps.has(messageKey(message))" class="my-2 text-center text-xs text-muted-foreground">
        <Button type="button" variant="ghost" size="xs" aria-label="Load missing history" @click="emit('locate', message.seq)">History gap · Load</Button>
      </div>
      <time
        v-if="startsDay(index)"
        class="mt-2 mb-3 flex items-center gap-2 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
        :datetime="new Date((message.createdAt ?? message.timestamp)!).toISOString()"
      >{{ dayLabel((message.createdAt ?? message.timestamp)!) }}</time>
      <div data-scroll-anchor class="flex items-end gap-2" :class="{ 'flex-row-reverse': message.user?.id === selfId }">
        <span v-if="message.user?.id !== selfId" class="block size-9 shrink-0" aria-hidden="true">
          <ChatAvatar v-if="!joinedAbove[index + 1]" class="size-full text-xs font-medium" :name="author(message)"
            :avatar="message.member?.avatar || message.user?.avatar" />
        </span>
        <ContextMenu>
          <ContextMenuTrigger as-child class="select-text">
            <MessageBubble
              :own="message.user?.id === selfId" :joined-above="joinedAbove[index]" :joined-below="joinedAbove[index + 1]"
              :author="groupChat && message.user?.id !== selfId && !joinedAbove[index] ? author(message) : undefined"
              :message="message" :lookup-message="lookupMessage" tabindex="0" role="group" :aria-label="`Message from ${author(message)}`"
              @locate="emit('locate', $event)"
            />
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem @select="emit('copy', message)">Copy</ContextMenuItem>
            <ContextMenuItem :disabled="message.id === undefined" @select="emit('reply', message)">Reply</ContextMenuItem>
            <ContextMenuItem @select="emit('copyPosition', message.seq)">Copy position</ContextMenuItem>
            <sad-slot name="message.menu" :message="message" />
            <ContextMenuItem v-if="canDelete && message.id !== undefined" variant="destructive"
              :disabled="deleting.has(messageKey(message))" @select="emit('delete', message)">
              Delete
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>
    </li>
  </ol>
  <section v-if="submissions.length" class="mt-3 border-t pt-2" aria-label="Send operations">
    <h3 class="mb-2 text-xs font-medium text-muted-foreground">Send operations</h3>
    <ul class="grid list-none gap-2 p-0">
      <li v-for="{ id, snapshot, error } in submissions" :key="id" class="rounded-lg border border-dashed px-3 py-2 [overflow-wrap:anywhere]">
        <div v-if="error === undefined" class="text-xs font-medium text-muted-foreground" role="status">Sending…</div>
        <div v-else class="text-xs font-medium text-destructive" role="alert">Send not confirmed: {{ error }}</div>
        <div v-if="snapshot.reply" class="mt-1 text-xs text-muted-foreground">{{ snapshot.reply.author }}: {{ snapshot.reply.preview }}</div>
        <div v-if="snapshot.text" class="whitespace-pre-wrap">{{ snapshot.text }}</div>
        <div v-for="(file, i) in snapshot.files" :key="i" class="text-sm">{{ file.name }}</div>
        <template v-if="error !== undefined">
          <p class="my-1 text-xs text-muted-foreground">The message may already have been sent. Resending starts a new send.</p>
          <div class="flex gap-1">
            <Button type="button" variant="outline" size="xs" :disabled="!canRetry" @click="emit('retry', id)">Resend</Button>
            <Button type="button" variant="outline" size="xs" @click="emit('dismiss', id)">Dismiss</Button>
          </div>
        </template>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { Ellipsis, Plus, Search } from '@lucide/vue'
import { messageText } from '@satoriapp/element'
import {
  Alert, AlertDescription, Button, ContextMenu,
  ContextMenuContent, ContextMenuItem, ContextMenuTrigger, Input, Popover, PopoverContent, PopoverTrigger,
  Tabs, TabsContent, TabsList, TabsTrigger, useElements,
} from '@satoriapp/ui'
import { computed, ref, watch } from 'vue'
import ChatAvatar from '../components/ChatAvatar.vue'
import MessageComposer from '../components/MessageComposer.vue'
import MessageTimeline from '../components/MessageTimeline.vue'
import NewChat from '../components/NewChat.vue'
import PlatformBadge from '../components/PlatformBadge.vue'
import { displayName, type ConversationTarget } from '../../shared/protocol.ts'
import { useChatSession } from '../composables/useChatSession.ts'

const props = defineProps<{ target?: ConversationTarget, messageSeq?: string }>()
const elementContributions = useElements()
const {
  connection, channels, selectedId, selected, currentStatus, canDelete, messages, gaps, hasMore, hasNewer, loading, messageList, floatingRegion, draft, attachments,
  reply, submissions, deleting, updating, error, historyError, onScroll, loadOlder, loadNewer, showLatest, locate, send,
  deleteMessage, dismissSend, retrySend, addFiles, removeFile, replyToMessage, clearReply, updateChannel, copyMessage, selectChannel,
  selectDirect, logins, accountError, retryAccounts,
} = useChatSession()

const search = ref('')
const filteredChannels = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  return channels.value.filter(channel => !query ||
    channel.name.toLocaleLowerCase().includes(query) ||
    channel.self_name.toLocaleLowerCase().includes(query) ||
    channel.platform.toLocaleLowerCase().includes(query),
  )
})
const previews = computed(() => new Map(channels.value.map(channel => [
  channel.conversation_id, channel.resource.message ? previewText(channel.resource.message.content ?? '') : 'No messages yet',
])))
const newChatOpen = ref(false)

function showChannel(target: ConversationTarget) {
  search.value = ''
  selectDirect(target)
}

watch(() => props.target, target => { if (target) showChannel(target) }, { immediate: true })
watch(() => props.messageSeq, seq => { if (seq) locate(seq) }, { immediate: true })

const tab = ref('Chat')
const moreOpen = ref(false)
const position = ref('')
watch(selectedId, () => {
  tab.value = 'Chat'
  moreOpen.value = false
  position.value = ''
})

function goToPosition() {
  moreOpen.value = false
  tab.value = 'Chat'
  locate(position.value.trim())
}

const status = {
  unconfigured: { label: 'Not configured', color: 'bg-muted-foreground' },
  connecting: { label: 'Connecting', color: 'bg-amber-500' },
  ready: { label: 'Connected', color: 'bg-lime-500' },
  offline: { label: 'Offline', color: 'bg-destructive' },
}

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

function previewText(content: string) { return messageText(content, elementContributions).replace(/\s+/g, ' ').trim() }

</script>

<template>
  <div class="chat min-h-0 min-w-0 gap-1">
    <nav class="panel" aria-label="Chats">
      <header class="panel-header gap-2 border-b-0 pr-2 pl-3 max-[565px]:h-10 max-[565px]:gap-1.5 max-[565px]:px-2">
        <div class="relative min-w-0 flex-1">
          <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            :model-value="search" class="rounded-full pl-9" type="search" aria-label="Search chats" placeholder="Search"
            @update:model-value="search = String($event)"
          />
        </div>
        <Button
          type="button" variant="ghost" size="icon-sm"
          aria-label="New chat" title="New chat" aria-haspopup="dialog" @click="newChatOpen = true"
        ><Plus aria-hidden="true" /></Button>
      </header>
      <div class="min-h-0 overflow-auto p-2">
        <template v-for="(channel, index) in filteredChannels" :key="channel.conversation_id">
          <h3 v-if="channel.resource.pinned && index === 0" class="mx-2 mt-2 mb-1 text-xs font-medium text-muted-foreground">Pinned</h3>
          <h3 v-else-if="!channel.resource.pinned && index > 0 && filteredChannels[index - 1].resource.pinned" class="mx-2 mt-2 mb-1 text-xs font-medium text-muted-foreground">Chats</h3>
          <ContextMenu>
            <ContextMenuTrigger as-child>
              <Button
                variant="ghost" class="h-auto min-h-16 w-full gap-2.5 rounded-xl p-2 text-start hover:bg-accent"
                :class="channel.conversation_id === selectedId ? 'bg-accent text-accent-foreground' : ''"
                type="button" :aria-current="channel.conversation_id === selectedId ? 'true' : undefined"
                @click="selectChannel(channel.conversation_id)"
              >
                <span class="relative shrink-0">
                  <ChatAvatar class="size-10 text-xs font-medium" :name="channel.name" :avatar="channel.avatar" />
                  <PlatformBadge :platform="channel.platform" />
                </span>
                <span class="grid min-w-0 flex-1 gap-0.5">
                  <span class="flex min-w-0 items-center gap-1.5">
                    <strong class="min-w-0 flex-1 truncate text-sm font-medium">{{ channel.name }}</strong>
                    <time
                      v-if="(channel.resource.message?.createdAt ?? channel.resource.message?.timestamp) !== undefined"
                      class="shrink-0 whitespace-nowrap text-xs text-muted-foreground"
                      :datetime="new Date((channel.resource.message?.createdAt ?? channel.resource.message?.timestamp)!).toISOString()"
                    >{{ channelDate((channel.resource.message?.createdAt ?? channel.resource.message?.timestamp)!) }}</time>
                  </span>
                  <span class="flex min-w-0 items-center gap-1.5">
                    <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{{ previews.get(channel.conversation_id) }}</span>
                    <span v-if="channel.resource.unread" class="rounded-full bg-primary px-1.5 text-xs text-primary-foreground"
                      :aria-label="`${channel.resource.unread} unread`">{{ channel.resource.unread }}</span>
                  </span>
                  <span class="sr-only">{{ channel.self_name }} · {{ channel.platform }}</span>
                </span>
              </Button>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem :disabled="updating.has(channel.conversation_id)" @select="updateChannel(channel, { pinned: !channel.resource.pinned })">
                {{ channel.resource.pinned ? 'Unpin conversation' : 'Pin conversation' }}
              </ContextMenuItem>
              <ContextMenuItem :disabled="updating.has(channel.conversation_id)" @select="updateChannel(channel, { hidden: true })">
                Hide conversation
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        </template>
        <p v-if="!channels.length && connection" class="m-2 text-xs text-muted-foreground">No known channels.</p>
        <p v-else-if="channels.length && !filteredChannels.length" class="m-2 text-xs text-muted-foreground" role="status">No matching chats.</p>
      </div>
    </nav>
    <NewChat
      v-if="newChatOpen" :logins="logins" :account-error="accountError"
      @created="showChannel" @close="newChatOpen = false" @retry="retryAccounts"
    />

    <Tabs v-model="tab" as="section" :unmount-on-hide="false" class="panel gap-0" aria-labelledby="conversation-title">
      <header class="panel-header h-14 pt-2 pr-2 max-[565px]:h-12 max-[565px]:gap-1.5 max-[565px]:px-2 max-[565px]:pt-1">
        <div class="flex min-w-0 items-center gap-2">
          <span
            class="size-2.5 shrink-0 rounded-full" :class="status[currentStatus].color"
            role="status" :title="status[currentStatus].label"
          ><span class="sr-only">{{ status[currentStatus].label }}</span></span>
          <h2 id="conversation-title" class="truncate text-base font-normal" :title="selected?.name">
            {{ selected?.name ?? 'Messages' }}
          </h2>
        </div>
        <div class="flex h-full shrink-0 items-center gap-1">
          <TabsList variant="line" aria-label="Conversation" class="p-0 group-data-horizontal/tabs:h-full">
            <TabsTrigger
              v-for="item in ['Chat', 'Info']" :key="item" :value="item"
              class="flex-none rounded-md border-0 px-2.5 font-normal text-foreground/80 after:inset-x-2.5! after:bottom-0! after:h-0.75! after:rounded-full after:bg-primary aria-selected:text-foreground aria-selected:after:opacity-100"
            >{{ item }}</TabsTrigger>
          </TabsList>
          <Popover v-model:open="moreOpen">
            <PopoverTrigger as-child>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="More options" title="More options" :disabled="!selected">
                <Ellipsis />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" class="w-60 p-3 shadow-md" aria-label="More options">
              <form class="grid gap-2" @submit.prevent="goToPosition">
                <label for="message-position" class="font-medium">Go to position</label>
                <div class="flex gap-2">
                  <Input
                    id="message-position" v-model="position" class="min-w-0" inputmode="numeric" placeholder="Message position"
                  />
                  <Button type="submit" variant="outline" :disabled="loading || !position.trim()">Go</Button>
                </div>
              </form>
            </PopoverContent>
          </Popover>
        </div>
      </header>

      <TabsContent value="Info" class="min-h-0 overflow-auto p-5">
        <Alert v-if="error" variant="destructive" class="mb-2"><AlertDescription class="break-words">{{ error }}</AlertDescription></Alert>
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-3 break-words [&_dt]:text-muted-foreground">
          <template v-if="selected">
            <dt>Channel</dt><dd>{{ selected.name }}</dd>
            <dt>Channel ID</dt><dd>{{ selected.channel_id }}</dd>
          </template>
          <template v-if="selected || connection?.account">
            <dt>Account</dt><dd>{{ selected?.self_name ?? (connection?.account?.user && displayName(connection.account.user)) }}</dd>
            <dt>Platform</dt><dd>{{ selected?.platform ?? connection?.account?.platform }}</dd>
          </template>
          <dt>Connection</dt><dd>{{ status[currentStatus].label }}</dd>
        </dl>
      </TabsContent>
      <TabsContent value="Chat" as-child>
        <div ref="messageList" class="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto [overflow-anchor:none]"
          @scroll.passive="onScroll">
          <div class="px-4 pt-3 max-[565px]:px-2">
            <p v-if="currentStatus === 'unconfigured'" class="mb-3 break-words text-center text-xs text-muted-foreground" role="status">
              No account connected. Connect an account to start chatting.
            </p>
            <template v-if="selected">
              <div v-if="hasMore" class="mb-3 flex justify-center">
                <Button type="button" variant="outline" size="sm" :disabled="loading" @click="loadOlder">
                  {{ historyError ? 'Retry history' : 'Load older' }}
                </Button>
              </div>
              <p v-if="loading && !messages.length" class="mb-3 break-words text-center text-xs text-muted-foreground" role="status">Loading messages…</p>
              <p v-else-if="!messages.length && !historyError" class="mb-3 break-words text-center text-xs text-muted-foreground">No messages yet.</p>
              <MessageTimeline
                :messages="messages" :gaps="gaps" :self-id="selected.self_id"
                :channel-id="selected.resource.channel.id"
                :group-chat="selected.resource.channel.type === 0" :deleting="deleting" :can-delete="canDelete"
                :submissions="submissions" :can-retry="currentStatus === 'ready'" @retry="retrySend" @dismiss="dismissSend"
                @copy="copyMessage(messageText($event.content ?? '', elementContributions))" @copy-position="copyMessage"
                @reply="replyToMessage($event, previewText($event.content ?? ''))" @delete="deleteMessage" @locate="locate"
              />
              <div v-if="hasNewer" class="mt-1 mb-3 flex justify-center gap-2">
                <Button type="button" variant="outline" size="sm" :disabled="loading" @click="loadNewer">Load newer</Button>
                <Button type="button" variant="outline" size="sm" :disabled="loading" @click="showLatest">Latest</Button>
              </div>
            </template>
            <p v-else-if="channels.length" class="mb-3 break-words text-center text-xs text-muted-foreground">Choose a channel to see its messages.</p>
          </div>

          <div
            v-if="selected || historyError || error" ref="floatingRegion"
            class="sticky bottom-0 z-10 mt-auto shrink-0 bg-gradient-to-t from-card via-card/95 to-transparent px-3 pt-6 pb-3 max-[565px]:px-2"
          >
            <Alert v-if="historyError" variant="destructive" class="mb-2 max-h-28 overflow-y-auto">
              <AlertDescription class="break-words">{{ historyError }}</AlertDescription>
            </Alert>
            <Alert v-if="error" variant="destructive" class="mb-2 max-h-28 overflow-y-auto">
              <AlertDescription class="break-words">{{ error }}</AlertDescription>
            </Alert>
            <MessageComposer
              v-if="selected" v-model="draft" :attachments="attachments" :reply="reply" :disabled="currentStatus !== 'ready'"
              @add-files="addFiles" @remove-file="removeFile" @clear-reply="clearReply" @send="send"
            >
              <template #top="{ insert }">
                <sad-slot
                  name="input-top" :conversation="selected" :messages="messages" :has-newer="hasNewer"
                  :disabled="currentStatus !== 'ready'" :insert="insert"
                />
              </template>
              <template #tools><sad-slot name="composer.toolbar" :conversation="selected" /></template>
            </MessageComposer>
          </div>
        </div>
      </TabsContent>
    </Tabs>
  </div>
</template>

<style scoped>
.chat { display: grid; grid-template: minmax(0, 1fr) / 260px minmax(0, 1fr); }
@media (max-width: 760px) {
  .chat { grid-template-columns: minmax(148px, 32%) minmax(0, 1fr); }
}
@media (max-width: 565px) {
  .chat { grid-template: minmax(86px, 25%) minmax(0, 1fr) / minmax(0, 1fr); }
}
</style>

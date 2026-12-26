<script setup lang="ts">
import { Alert, AlertDescription, Button } from '@satoriapp/ui'
import type { Universal as SP } from '@satorijs/core'
import { computed } from 'vue'
import { accountLabel, displayName, loginKey, type ConversationTarget } from '../../shared/protocol.ts'
import ChatAvatar from './ChatAvatar.vue'
import { useDirectoryPage } from '../composables/useDirectoryPage.ts'
import { useIM } from '../composables/useIM.ts'

const props = defineProps<{
  login: SP.Login, guild: SP.Guild, canOpen: boolean
}>()
const emit = defineEmits<{ open: [channel: ConversationTarget] }>()
const im = useIM()
const directoryKey = computed(() => JSON.stringify([loginKey(props.login), props.login.status, props.guild.id]))
const { items: channels, loading: loadingChannels, error: channelError, hasMore: moreChannels, load: loadChannels } = useDirectoryPage(
  () => props.login.features?.includes('channel.list') ? directoryKey.value : undefined,
  next => im.login(props.login).getChannelList(props.guild.id, next),
  channel => channel.id,
)
const { items: members, loading: loadingMembers, error: memberError, hasMore: moreMembers, load: loadMembers } = useDirectoryPage(
  () => props.login.features?.includes('guild.member.list') ? directoryKey.value : undefined,
  next => im.login(props.login).getGuildMemberList(props.guild.id, next),
  member => member.user?.id,
)
</script>

<template>
  <article>
    <ChatAvatar class="mx-auto mb-4 size-20 text-2xl font-semibold" :name="guild.name || guild.id" :avatar="guild.avatar" :login="login" :guild="guild" />
    <h2 class="text-center text-xl font-semibold [overflow-wrap:anywhere]">{{ guild.name || guild.id }}</h2>
    <p class="mt-2 text-center text-xs text-muted-foreground [overflow-wrap:anywhere]">View as {{ accountLabel(login) }}</p>
    <div class="slot-actions mt-3">
      <sad-slot name="person.guild.actions" :login="login" :guild="guild" />
    </div>
    <div class="slot-stack mt-3">
      <sad-slot name="person.guild.info" :login="login" :guild="guild" />
    </div>
    <section class="mt-5 text-left" aria-label="Channels">
      <h3 class="font-medium">Channels</h3>
      <ul class="mt-2 grid justify-items-start gap-1.5">
        <li v-for="channel in channels" :key="channel.id" class="max-w-full [overflow-wrap:anywhere]">
          <Button v-if="channel.type === 0" type="button" variant="outline" size="sm"
            class="h-auto min-h-8 max-w-full justify-start whitespace-normal py-1 text-left [overflow-wrap:anywhere]" :disabled="!canOpen"
            @click="emit('open', { login, channel, guild })">
            {{ channel.name || channel.id }}
          </Button>
          <span v-else>{{ channel.name || channel.id }}</span>
        </li>
      </ul>
      <p v-if="loadingChannels" class="loading-status mt-2 text-xs text-muted-foreground" role="status">Loading channels…</p>
      <Alert v-else-if="channelError" variant="destructive" class="mt-2 [overflow-wrap:anywhere]">
        <AlertDescription class="text-xs">{{ channelError }}</AlertDescription>
      </Alert>
      <p v-else-if="!login.features?.includes('channel.list')" class="mt-2 text-xs text-muted-foreground">Channel browsing is unavailable for this account.</p>
      <p v-else-if="!channels.length && !moreChannels" class="mt-2 text-xs text-muted-foreground">No channels.</p>
      <Button v-if="moreChannels || channelError" type="button" variant="outline" size="sm" class="mt-2" :disabled="loadingChannels" @click="loadChannels">
        {{ channelError ? 'Retry channels' : 'Load more channels' }}
      </Button>
      <p v-if="!canOpen && channels.some(channel => channel.type === 0)" class="mt-2 text-xs text-muted-foreground">The chat page is not available.</p>
    </section>
    <section class="mt-5 text-left" aria-label="Members">
      <h3 class="font-medium">Members</h3>
      <ul class="mt-2 grid grid-cols-1 gap-1.5">
        <li v-for="member in members" :key="member.user!.id" class="flex items-center gap-2">
          <ChatAvatar class="size-7 text-xs" :name="displayName(member.user!, member)" :avatar="member.avatar || member.user!.avatar"
            :login="login" :guild="guild" :user="member.user" :member="member" />
          <span class="min-w-0 [overflow-wrap:anywhere]">{{ displayName(member.user!, member) }}</span>
          <span class="slot-actions max-w-[40%]">
            <sad-slot name="person.member.actions" :login="login" :guild="guild" :member="member" />
          </span>
        </li>
      </ul>
      <p v-if="loadingMembers" class="loading-status mt-2 text-xs text-muted-foreground" role="status">Loading members…</p>
      <Alert v-else-if="memberError" variant="destructive" class="mt-2 [overflow-wrap:anywhere]">
        <AlertDescription class="text-xs">{{ memberError }}</AlertDescription>
      </Alert>
      <p v-else-if="!login.features?.includes('guild.member.list')" class="mt-2 text-xs text-muted-foreground">Member browsing is unavailable for this account.</p>
      <p v-else-if="!members.length && !moreMembers" class="mt-2 text-xs text-muted-foreground">No members.</p>
      <Button v-if="moreMembers || memberError" type="button" variant="outline" size="sm" class="mt-2" :disabled="loadingMembers" @click="loadMembers">
        {{ memberError ? 'Retry members' : 'Load more members' }}
      </Button>
    </section>
  </article>
</template>

<script setup lang="ts">
import { resolveMedia } from '@satoriapp/element'
import { Avatar, AvatarFallback, AvatarImage, useContext } from '@satoriapp/ui'
import type { Universal as SP } from '@satorijs/core'
import { computed } from 'vue'

const props = defineProps<{
  name: string
  avatar?: string
  login: SP.Login
  channel?: SP.Channel
  user?: SP.User
  guild?: SP.Guild
  member?: SP.GuildMember
}>()
const mediaBase = useContext().get('mediaBase')!
const src = computed(() => resolveMedia(props.avatar, mediaBase))

const initials = computed(() => {
  const match = /^\s*(\S)\S*(?:\s+(\S))?/u.exec(props.name)
  return match ? (match[1] + (match[2] ?? '')).toLocaleUpperCase() : '#'
})
</script>

<template>
  <Avatar :key="src" aria-hidden="true">
    <AvatarImage :src="src" alt="" />
    <AvatarFallback class="text-[length:inherit]">{{ initials }}</AvatarFallback>
    <span class="slot-overlay" inert>
      <sad-slot name="avatar.overlay" :login="login" :channel="channel" :user="user" :guild="guild" :member="member" />
    </span>
    <span class="slot-badge absolute end-0 top-0 max-h-[45%] max-w-[45%]" inert>
      <sad-slot name="avatar.badge" single :login="login" :channel="channel" :user="user" :guild="guild" :member="member" />
    </span>
  </Avatar>
</template>

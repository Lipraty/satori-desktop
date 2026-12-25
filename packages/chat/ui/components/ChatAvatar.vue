<script setup lang="ts">
import { resolveMedia } from '@satoriapp/element'
import { Avatar, AvatarFallback, AvatarImage, useContext } from '@satoriapp/ui'
import { computed } from 'vue'

const props = defineProps<{
  name: string, avatar?: string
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
  </Avatar>
</template>

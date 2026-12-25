<script setup lang="ts">
import type { AvatarImageProps } from 'reka-ui'
import { AvatarImage } from 'reka-ui'

const { src, ...props } = defineProps<Partial<AvatarImageProps>>()
</script>

<template>
  <AvatarImage
    v-if="src"
    :src="src"
    data-slot="avatar-image"
    v-bind="props"
    class="rounded-full aspect-square size-full object-cover"
  >
    <slot />
  </AvatarImage>
</template>

<script setup lang="ts">
import { Badge } from '@satoriapp/ui'
import type { ConfigServiceInfo } from '../../shared/protocol.ts'

defineProps<{ services: Readonly<Record<string, ConfigServiceInfo>>, empty: string }>()
</script>

<template>
  <dl v-if="Object.keys(services).length">
    <div v-for="(info, name) in services" :key="name" class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b py-2 break-all">
      <dt><code>{{ name }}</code></dt>
      <dd class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Badge :variant="info.available ? 'default' : 'secondary'">{{ info.available ? 'available' : 'missing' }}</Badge>
        <span v-if="info.provider" class="text-xs text-muted-foreground">Provider: <code>{{ info.provider }}</code></span>
      </dd>
    </div>
  </dl>
  <p v-else class="text-xs text-muted-foreground">{{ empty }}</p>
</template>

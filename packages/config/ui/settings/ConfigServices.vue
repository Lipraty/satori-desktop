<script setup lang="ts">
import type { ConfigServiceInfo } from '../../shared/protocol.ts'

defineProps<{ services: Readonly<Record<string, ConfigServiceInfo>>, empty: string }>()
</script>

<template>
  <dl v-if="Object.keys(services).length" class="service-list">
    <div v-for="(info, name) in services" :key="name" class="service-row">
      <dt><code>{{ name }}</code></dt>
      <dd>
        <span class="fluent-badge" :data-tone="info.available ? 'success' : 'warning'">{{ info.available ? 'available' : 'missing' }}</span>
        <span v-if="info.provider" class="fluent-caption">Provider: <code>{{ info.provider }}</code></span>
      </dd>
    </div>
  </dl>
  <p v-else class="fluent-caption">{{ empty }}</p>
</template>

<style scoped>
.service-list { margin: 0; }
.service-row, .service-row dd { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
.service-row { justify-content: space-between; padding: 8px 0; border-block-end: 1px solid var(--colorNeutralStroke2); overflow-wrap: anywhere; }
.service-row dd { margin: 0; }
p { margin: 0; }
</style>

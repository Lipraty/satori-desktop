<script setup lang="ts">
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuRoot, DropdownMenuTrigger, SwitchRoot, SwitchThumb, TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { computed, ref } from 'vue'
import { emptyConfig, pluginTones, SchemaForm, schemaHasFields, type ConfigDraft, type ConfigTreeEntry } from '@satoriapp/config/editor'
import type { NetworkLogin } from '../../shared/protocol.ts'
import NetworkAccounts from '../accounts/NetworkAccounts.vue'

const props = defineProps<{
  entry: ConfigTreeEntry
  config: Readonly<ConfigDraft>
  dirty: boolean
  busy: boolean
  logins?: readonly NetworkLogin[]
  loading: boolean
  mutationError?: string
}>()
const emit = defineEmits<{
  toggle: [id: string, enabled: boolean]
  remove: [id: string]
  'update:config': [id: string, config: ConfigDraft]
  save: [id: string]
  discard: [id: string]
}>()

const title = computed(() => props.entry.label ?? props.entry.name)
const hasConfig = computed(() => schemaHasFields(props.entry.schema))
const logins = computed(() => props.logins?.filter(login => login.adapter_id === props.entry.id))
const tab = ref<string | number>('account')
const confirmRemove = ref(false)
</script>

<template>
  <article class="detail-pane" :aria-label="`${title} connection details`">
    <header class="detail-header">
      <div class="title-line">
        <h3>{{ title }}</h3>
        <span class="fluent-badge" role="status" :data-tone="pluginTones[entry.state]">{{ entry.state }}</span>
      </div>
      <p class="metadata fluent-caption"><code>{{ entry.id }}</code><span aria-hidden="true">·</span><code>{{ entry.name }}</code></p>
      <div class="actions">
        <div class="enable-control">
          <SwitchRoot
            class="fluent-switch" :model-value="!entry.disabled" :disabled="busy" :aria-label="`Enable ${title}`"
            @update:model-value="emit('toggle', entry.id, $event)"
          ><SwitchThumb class="fluent-switch-thumb" /></SwitchRoot>
          <span>{{ entry.disabled ? 'Disabled' : 'Enabled' }}</span>
        </div>
        <button type="button" class="fluent-button fluent-button--brand" :disabled="busy || !dirty" @click="emit('save', entry.id)">Save</button>
        <button v-if="dirty" type="button" class="fluent-button" :disabled="busy" @click="emit('discard', entry.id)">Discard</button>
        <DropdownMenuRoot>
          <DropdownMenuTrigger as-child>
            <button type="button" class="fluent-button more-button" :disabled="busy" aria-label="More connection actions">⋯</button>
          </DropdownMenuTrigger>
          <DropdownMenuContent class="action-menu" :side-offset="4" align="end">
            <DropdownMenuItem class="action-item" :disabled="busy || !hasConfig" @select="emit('update:config', entry.id, emptyConfig)">Reset to schema defaults</DropdownMenuItem>
            <DropdownMenuItem class="action-item remove-button" :disabled="busy" @select="confirmRemove = true">Remove connection</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenuRoot>
      </div>
      <div v-if="confirmRemove" class="fluent-alert confirm" role="group" aria-label="Confirm removal">
        <p>Remove <strong>{{ title }}</strong>? This removes the connection from the configuration.</p>
        <div class="actions">
          <button type="button" class="fluent-button" :disabled="busy" @click="confirmRemove = false">Cancel</button>
          <button type="button" class="fluent-button remove-button" :disabled="busy" @click="emit('remove', entry.id)">Confirm removal</button>
        </div>
      </div>
    </header>

    <TabsRoot v-model="tab" class="detail-tabs">
      <TabsList class="fluent-tabs" aria-label="Connection details">
        <TabsTrigger class="fluent-tab" value="account">Account</TabsTrigger>
        <TabsTrigger class="fluent-tab" value="configuration">
          Configuration<span v-if="dirty" class="unsaved" title="Unsaved configuration"><span class="fluent-visually-hidden"> unsaved</span></span>
        </TabsTrigger>
      </TabsList>
      <p v-if="mutationError" class="fluent-alert action-error" role="alert">{{ mutationError }}</p>
      <TabsContent class="detail-content" value="account">
        <p v-if="entry.error" class="fluent-alert" role="alert"><strong>Runtime error:</strong> {{ entry.error }}</p>
        <NetworkAccounts :logins="logins" :loading="loading" />
        <sad-slot v-if="logins?.length" name="network-account" :match="entry.name" single :logins="logins" class="account-contribution" />
      </TabsContent>
      <TabsContent class="detail-content" value="configuration">
        <form v-if="hasConfig" @submit.prevent="emit('save', entry.id)">
          <SchemaForm
            :schema="entry.schema" :model-value="config" :disabled="busy"
            @update:model-value="emit('update:config', entry.id, $event as ConfigDraft)"
          />
        </form>
        <p v-else class="fluent-caption">No editable configuration is available for this connection.</p>
      </TabsContent>
    </TabsRoot>
  </article>
</template>

<style scoped>
.detail-pane { min-width: 0; min-height: 0; overflow: auto; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusLarge); background: var(--colorNeutralBackground2); }
.detail-header { padding: 16px 18px 12px; }
.title-line, .metadata, .actions, .enable-control { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.title-line { gap: 10px; }
.title-line h3 { margin: 0; font-size: var(--fontSizeBase500); line-height: var(--lineHeightBase500); overflow-wrap: anywhere; }
.metadata { margin: 2px 0 14px; overflow-wrap: anywhere; }
.enable-control { margin-inline-end: auto; }
.more-button { min-width: 32px; font-size: 20px; line-height: 1; }
.action-menu { z-index: 10; min-width: 190px; padding: 4px; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusLarge); background: var(--colorNeutralBackground1); box-shadow: var(--shadow1); }
.action-item { padding: 7px 10px; border-radius: var(--borderRadiusMedium); cursor: pointer; outline: none; }
.action-item[data-highlighted] { background: var(--colorNeutralBackgroundHover); }
.action-item[data-disabled] { opacity: .5; cursor: default; }
.remove-button { color: var(--colorStatusDangerForeground1); }
.confirm { margin-block-start: 10px; }
.confirm p { margin: 0 0 8px; }
.detail-tabs .fluent-tabs { padding-inline: 12px; }
.detail-content { padding: 16px 18px; }
.detail-content > :first-child { margin-block-start: 0; }
.detail-content > p { margin: 0 0 12px; }
.account-contribution { margin-block-start: 16px; }
.action-error { margin: 12px 18px 0; }
.unsaved { width: 6px; height: 6px; border-radius: 50%; background: var(--colorBrandForeground1); }
</style>

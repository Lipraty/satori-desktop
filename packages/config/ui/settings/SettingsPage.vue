<script setup lang="ts">
import { ChevronRight, HardDrive, Palette, Puzzle } from '@lucide/vue'
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@satoriapp/ui'
import { computed, useTemplateRef } from 'vue'
import AppSettings from './AppSettings.vue'
import ConfigTree from './ConfigTree.vue'
import PluginActions from './PluginActions.vue'
import StorageSettings from './StorageSettings.vue'

const titles = { appearance: 'App', storage: 'Storage & Data', plugins: 'My Plugin' }
const tab = defineModel<keyof typeof titles>('tab', { required: true })
const tree = useTemplateRef('tree')
const pluginName = computed(() => {
  const entry = tree.value?.selected
  if (entry) return entry.label && entry.label !== entry.name ? entry.label : entry.name.split('/').at(-1)
})
</script>

<template>
  <section class="panel h-full" aria-labelledby="settings-title">
    <header class="panel-header gap-2 px-3 max-[480px]:h-auto max-[480px]:min-h-14 max-[480px]:flex-wrap max-[480px]:py-2">
      <h2 id="settings-title" class="flex min-w-0 items-center gap-1 max-[480px]:w-full">
        <DropdownMenu :modal="false">
          <DropdownMenuTrigger as-child>
            <Button type="button" variant="ghost" class="rounded-lg px-2 text-base font-semibold">
              {{ titles[tab] }}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent class="max-w-[90vw] shadow-md">
            <DropdownMenuItem @select="tab = 'appearance'"><Palette />{{ titles.appearance }}</DropdownMenuItem>
            <DropdownMenuItem @select="tab = 'storage'"><HardDrive />{{ titles.storage }}</DropdownMenuItem>
            <DropdownMenuItem @select="tab = 'plugins'"><Puzzle />My Plugins</DropdownMenuItem>
            <sad-slot name="settings.menu" />
          </DropdownMenuContent>
        </DropdownMenu>
        <template v-if="tab === 'plugins' && tree?.selected">
          <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="truncate pl-1 text-base" :title="tree.selected.name" aria-current="page">{{ pluginName }}</span>
        </template>
      </h2>
      <PluginActions v-if="tab === 'plugins' && tree?.selected" :key="tree.selected.id" :editor="tree.editor" :entry="tree.selected" />
    </header>

    <AppSettings v-if="tab === 'appearance'" class="content-in" />
    <StorageSettings v-if="tab === 'storage'" class="content-in" />
    <KeepAlive>
      <ConfigTree v-if="tab === 'plugins'" ref="tree" />
    </KeepAlive>
  </section>
</template>

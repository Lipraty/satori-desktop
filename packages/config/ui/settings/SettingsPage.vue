<script setup lang="ts">
import { ChevronRight, HardDrive, Palette, Puzzle } from '@lucide/vue'
import { Alert, AlertDescription, brandAccents, Button, colorModes, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, RadioGroup, RadioGroupItem, Switch, useTheme } from '@satoriapp/ui'
import { computed, ref } from 'vue'
import { useConfigTree } from '../useConfigEditor.ts'
import ConfigTree from './ConfigTree.vue'
import NativeFilePicker from './NativeFilePicker.vue'
import PluginActions from './PluginActions.vue'
import StorageSettings from './StorageSettings.vue'

const titles = { appearance: 'Appearance Settings', storage: 'Storage & Data', plugins: 'My Plugin' }
const tab = defineModel<keyof typeof titles>('tab', { required: true })
const editor = useConfigTree()
const { index, snapshotError, saveError } = editor
const selectedId = ref('')
const selected = computed(() => snapshotError.value ? undefined
  : index.value.byId.get(selectedId.value) ?? index.value.children.get(null)?.[0])
const pluginName = computed(() => {
  const entry = selected.value
  if (entry) return entry.label && entry.label !== entry.name ? entry.label : entry.name.split('/').at(-1)
})
const desktop = !!window.sadDesktop
const { mode, brand, showPlatformBadges } = useTheme()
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
          <DropdownMenuContent class="shadow-md">
            <DropdownMenuItem @select="tab = 'appearance'"><Palette />Appearance Settings</DropdownMenuItem>
            <DropdownMenuItem @select="tab = 'storage'"><HardDrive />Storage &amp; Data</DropdownMenuItem>
            <DropdownMenuItem @select="tab = 'plugins'"><Puzzle />My Plugins</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <template v-if="tab === 'plugins' && selected">
          <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="truncate pl-1 text-base" :title="selected.name" aria-current="page">{{ pluginName }}</span>
        </template>
      </h2>
      <PluginActions v-if="tab === 'plugins' && selected" :key="selected.id" :editor="editor" :entry="selected" />
    </header>

    <Alert v-if="saveError" variant="destructive" class="m-3 w-auto shrink-0">
      <AlertDescription>{{ saveError }}</AlertDescription>
    </Alert>

    <div v-show="tab === 'plugins'" class="min-h-0 flex-1 overflow-hidden">
      <ConfigTree :editor="editor" :selected="selected" @select="selectedId = $event" />
    </div>

    <StorageSettings v-show="tab === 'storage'" />

    <div v-show="tab === 'appearance'" class="min-h-0 flex-1 overflow-auto px-6 py-5 max-[570px]:px-3.5">
        <section class="mx-auto max-w-215" aria-labelledby="appearance-title">
          <h3 id="appearance-title" class="mb-2 text-lg font-medium">Appearance</h3>
          <div class="grid min-h-15.5 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b py-3 max-[460px]:grid-cols-1 max-[460px]:justify-items-start">
            <div>
              <strong id="color-mode" class="font-medium">Color mode</strong>
              <p class="mt-1 text-xs text-muted-foreground">Choose light or dark, or follow your system settings.</p>
            </div>
            <RadioGroup v-model="mode" name="color-mode" orientation="horizontal" aria-labelledby="color-mode" class="flex w-auto flex-wrap gap-4">
              <label v-for="(label, value) in colorModes" :key="value" class="flex cursor-pointer items-center gap-2">
                <RadioGroupItem :value="value" />{{ label }}
              </label>
            </RadioGroup>
          </div>
          <div class="grid min-h-15.5 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b py-3 max-[460px]:grid-cols-1 max-[460px]:justify-items-start">
            <div>
              <strong id="brand-accent" class="font-medium">Brand accent</strong>
              <p class="mt-1 text-xs text-muted-foreground">{{ brandAccents[brand].label }}</p>
            </div>
            <RadioGroup v-model="brand" name="brand-accent" orientation="horizontal" aria-labelledby="brand-accent" class="flex w-auto gap-2">
              <RadioGroupItem v-for="(accent, value) in brandAccents" :key="value" :value="value"
                :title="accent.label" :aria-label="accent.label" :style="{ backgroundColor: accent.color }"
                class="size-6 items-center justify-center border-0 after:inset-0" />
            </RadioGroup>
          </div>
          <div class="grid min-h-15.5 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b py-3 max-[460px]:grid-cols-1 max-[460px]:justify-items-start">
            <div>
              <strong id="platform-badges" class="font-medium">Platform badges</strong>
              <p class="mt-1 text-xs text-muted-foreground">Show the platform on conversation avatars.</p>
            </div>
            <Switch v-model="showPlatformBadges" aria-labelledby="platform-badges" />
          </div>
        </section>
        <section v-if="desktop" class="mx-auto mt-6 max-w-215" aria-labelledby="desktop-actions-title">
          <h3 id="desktop-actions-title" class="mb-2 text-lg font-medium">Desktop Actions</h3>
          <NativeFilePicker />
        </section>
    </div>
  </section>
</template>

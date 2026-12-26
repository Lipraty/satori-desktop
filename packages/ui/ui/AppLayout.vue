<script setup lang="ts">
import { MessageCircle } from '@lucide/vue'
import { useWindowFocus } from '@vueuse/core'
import NavigationRail from './components/NavigationRail.vue'
import { PageOutlet, useActivePage } from './composables/pages.ts'

defineProps<{ emptyMessage?: string }>()

const selectedPage = useActivePage()
const macOS = navigator.platform.startsWith('Mac')
const focused = useWindowFocus()
</script>

<template>
  <div class="grid h-dvh grid-rows-[2.75rem_minmax(0,1fr)] bg-muted/60">
    <header
      class="system-bar grid items-center gap-2 pr-3 pl-4 transition-opacity select-none"
      :class="[macOS ? 'mac' : 'grid-cols-[1fr_auto]', { 'opacity-65': !focused }]"
    >
      <h1 class="flex items-center gap-2 truncate" :class="{ 'col-start-2 font-medium': macOS }">
        <MessageCircle v-if="!macOS" class="size-5 text-sidebar-primary" />Satori Desktop
      </h1>
      <div class="slot-actions max-w-[min(100%,40vw)] justify-self-end [-webkit-app-region:no-drag]">
        <sad-slot name="system-actions" />
      </div>
    </header>

    <div class="flex min-h-0 pr-3 pb-3 pl-2 max-sm:pr-1.5 max-sm:pl-0.5">
      <NavigationRail :class="{ 'opacity-80': !focused }" />

      <main class="grid min-w-0 flex-1 grid-cols-1 grid-rows-1">
        <PageOutlet v-if="selectedPage?.layout === 'custom'" />
        <section v-else-if="selectedPage" class="panel" aria-labelledby="page-title">
          <header class="panel-header">
            <h2 id="page-title" class="panel-title min-w-0 truncate" :title="selectedPage.title">{{ selectedPage.title }}</h2>
          </header>
          <div class="panel-body flex-1">
            <PageOutlet />
          </div>
        </section>
        <p v-else-if="emptyMessage" class="m-3 text-xs text-muted-foreground" role="status">{{ emptyMessage }}</p>
      </main>
    </div>
  </div>
</template>

<style scoped>
.system-bar {
  width: env(titlebar-area-width, 100%);
  margin-left: env(titlebar-area-x, 0px);
  -webkit-app-region: drag;
}
.mac {
  grid-template-columns: minmax(76px, 1fr) minmax(0, max-content) minmax(76px, 1fr);
  padding-inline: 12px;
}
</style>

<script setup lang="ts">
import { useNavigation } from './composables/context.ts'
import { PageOutlet, useActivePage, usePages } from './composables/pages.ts'
import { FluentIcon } from './icons.ts'

defineProps<{ showEmpty: boolean }>()

const pages = usePages()
const selectedPage = useActivePage()
const selectPage = useNavigation()
</script>

<template>
  <div class="default-shell">
    <header class="system-bar">
      <h1>Satori Desktop</h1>
      <div class="system-actions">
        <sad-slot name="system-actions" />
      </div>
    </header>

    <div class="app-layout">
      <nav v-if="pages.length" class="activity-rail" aria-label="Pages">
        <button
          v-for="page in pages" :key="page.path" type="button" class="activity-item"
          :class="{ 'activity-item--bottom': page.placement === 'bottom' }"
          :aria-current="selectedPage?.path === page.path ? 'page' : undefined"
          :aria-label="page.title" :title="page.title" @click="selectPage(page.path)"
        >
          <FluentIcon :name="page.icon" :filled="selectedPage?.path === page.path" />
          <span>{{ page.title }}</span>
        </button>
      </nav>

      <main class="app-main">
        <PageOutlet v-if="selectedPage?.layout === 'custom'" />
        <section v-else-if="selectedPage" class="fluent-panel" aria-labelledby="page-title">
          <header class="fluent-panel-header">
            <h2 id="page-title" class="fluent-panel-title">{{ selectedPage.title }}</h2>
          </header>
          <div class="fluent-panel-body">
            <PageOutlet />
          </div>
        </section>
        <p v-else-if="showEmpty" class="empty-state fluent-caption" role="status">No pages are active.</p>
      </main>
    </div>
  </div>
</template>

<style scoped>
.default-shell {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-rows: 44px minmax(0, 1fr);
  height: 100dvh;
  background: radial-gradient(ellipse at 0% 0%, var(--colorNeutralBackground1), var(--colorNeutralBackground3));
}
.default-shell::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background: color-mix(in srgb, var(--brandAccent) 12%, transparent);
  backdrop-filter: blur(5px);
  pointer-events: none;
}

.system-bar {
  position: relative;
  display: grid;
  place-items: center;
  user-select: none;
  -webkit-app-region: drag;
}
.system-bar h1 {
  margin: 0;
  font-size: var(--fontSizeBase300);
  line-height: var(--lineHeightBase300);
  font-weight: var(--fontWeightMedium);
}
.system-actions {
  position: absolute;
  right: calc(10px + 100vw - env(titlebar-area-width, 100vw) - env(titlebar-area-x, 0px));
  display: flex;
  align-items: center;
  gap: 6px;
  -webkit-app-region: no-drag;
}

.app-layout {
  display: flex;
  gap: 10px;
  min-height: 0;
  padding: 0 10px 10px;
}
.activity-rail {
  display: flex;
  flex: 0 0 64px;
  flex-direction: column;
  gap: 5px;
  overflow: auto;
  scrollbar-width: none;
}
.activity-item {
  position: relative;
  display: grid;
  flex: 0 0 64px;
  align-content: center;
  justify-items: center;
  gap: 4px;
  width: 64px;
  padding: 0 3px;
  border: 0;
  border-radius: var(--borderRadiusLarge);
  background: transparent;
  color: var(--colorNeutralForeground2);
  transition: background-color var(--durationFast) var(--curveEasyEase), color var(--durationFast) var(--curveEasyEase);
}
.activity-item--bottom { margin-block-start: auto; }
.activity-item--bottom + .activity-item--bottom { margin-block-start: 0; }
.activity-item span {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  width: 100%;
  overflow: hidden;
  font-size: var(--fontSizeBase200);
  line-height: var(--lineHeightBase200);
  overflow-wrap: anywhere;
}
.activity-item::before {
  content: '';
  position: absolute;
  inset-block-start: calc(50% - 12px);
  inset-inline-start: 0;
  width: 4px;
  height: 24px;
  border-radius: 0 4px 4px 0;
  background: var(--colorBrandStroke1);
  opacity: 0;
  transition: opacity var(--durationFast) var(--curveEasyEase);
}
.activity-item:hover, .activity-item[aria-current] {
  background: var(--colorNeutralBackground1);
  color: var(--colorBrandForeground1);
  box-shadow: var(--shadow1);
}
.activity-item[aria-current]::before { opacity: 1; }
.activity-item[aria-current] span { display: none; }
.activity-item:focus-visible { outline-offset: -2px; }
.app-main { display: grid; flex: 1; grid-template: minmax(0, 1fr) / minmax(0, 1fr); min-width: 0; }
.app-main > .fluent-panel > .fluent-panel-body { flex: 1; }
.empty-state { margin: 12px 10px; }

@media (max-width: 500px) {
  .system-bar h1 { transform: translateX(-10px); }
}
</style>

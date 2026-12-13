<script setup lang="ts">
import { brandAccents, colorModes, useSlotContributions, useTheme } from '@satoriapp/ui'
import ConfigTree from './components/ConfigTree.vue'
import { SwitchRoot, SwitchThumb, TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'

const tab = defineModel<string | number>('tab', { default: 'plugins' })
const desktopActions = useSlotContributions('desktop-actions')
const { mode, brand, showPlatformBadges } = useTheme()
</script>

<template>
  <section class="fluent-panel" aria-labelledby="settings-title">
    <header class="fluent-panel-header">
      <h2 id="settings-title" class="fluent-panel-title">Settings</h2>
    </header>

    <TabsRoot v-model="tab" class="settings-tabs" :unmount-on-hide="false">
      <TabsList class="fluent-tabs settings-nav" aria-label="Settings">
        <TabsTrigger class="fluent-tab" value="plugins">Plugins</TabsTrigger>
        <TabsTrigger class="fluent-tab" value="appearance">Appearance</TabsTrigger>
      </TabsList>

      <TabsContent class="fluent-panel-body settings-tree" value="plugins">
        <ConfigTree />
      </TabsContent>

      <TabsContent class="fluent-panel-body settings" value="appearance">
        <section aria-labelledby="appearance-title">
          <h3 id="appearance-title">Appearance</h3>
          <div class="setting-row">
            <div>
              <strong id="color-mode">Color mode</strong>
              <p class="fluent-caption">Choose light or dark, or follow your system settings.</p>
            </div>
            <div class="mode-choices" role="radiogroup" aria-labelledby="color-mode">
              <label v-for="(label, value) in colorModes" :key="value" class="theme-choice">
                <input v-model="mode" type="radio" name="color-mode" :value="value" class="fluent-visually-hidden">
                <span class="mode-choice">{{ label }}</span>
              </label>
            </div>
          </div>
          <div class="setting-row">
            <div>
              <strong id="brand-accent">Brand accent</strong>
              <p class="fluent-caption">{{ brandAccents[brand].label }}</p>
            </div>
            <div class="brand-choices" role="radiogroup" aria-labelledby="brand-accent">
              <label v-for="(accent, value) in brandAccents" :key="value" class="theme-choice" :title="accent.label">
                <input v-model="brand" type="radio" name="brand-accent" :value="value" class="fluent-visually-hidden">
                <span class="swatch" :style="{ '--swatch': accent.color }" aria-hidden="true" />
                <span class="fluent-visually-hidden">{{ accent.label }}</span>
              </label>
            </div>
          </div>
          <div class="setting-row">
            <div>
              <strong id="platform-badges">Platform badges</strong>
              <p class="fluent-caption">Show the platform on conversation avatars.</p>
            </div>
            <SwitchRoot v-model="showPlatformBadges" class="fluent-switch" aria-labelledby="platform-badges">
              <SwitchThumb class="fluent-switch-thumb" />
            </SwitchRoot>
          </div>
        </section>
        <section v-if="desktopActions.length" aria-labelledby="desktop-actions-title">
          <h3 id="desktop-actions-title">Desktop Actions</h3>
          <sad-slot name="desktop-actions" />
        </section>
      </TabsContent>
    </TabsRoot>
  </section>
</template>

<style scoped>
.settings-tabs { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.settings-nav { padding-inline: 14px; }
.settings-tree { flex: 1; padding: 12px; overflow: hidden; }
.settings { padding: 20px 24px; }
.settings > section { max-width: 860px; }
.settings > section + section { margin-block-start: 26px; }
.settings h3 {
  margin: 0 0 8px;
  font-size: var(--fontSizeBase500);
  line-height: var(--lineHeightBase500);
  font-weight: var(--fontWeightSemibold);
}
.setting-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px 16px;
  min-height: 62px;
  padding-block: 12px;
  border-block-end: 1px solid var(--colorNeutralStroke2);
}
.setting-row p { margin: 3px 0 0; }
.setting-row strong { font-weight: var(--fontWeightSemibold); }
.brand-choices { display: flex; align-items: center; gap: 8px; }
.theme-choice { position: relative; cursor: pointer; }
.mode-choices {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--colorNeutralStroke1);
  border-radius: var(--borderRadiusLarge);
  background: var(--colorNeutralBackground1);
}
.mode-choice {
  display: block;
  padding: 4px 8px;
  border-radius: var(--borderRadiusMedium);
  font-weight: var(--fontWeightSemibold);
  transition: background-color var(--durationFast) var(--curveEasyEase);
}
.theme-choice:hover .mode-choice { background: var(--colorNeutralBackgroundHover); }
.theme-choice :checked + .mode-choice {
  background: var(--colorBrandBackground2);
  color: var(--colorBrandForeground1);
}
.theme-choice :focus-visible + :is(.mode-choice, .swatch) {
  outline: 2px solid var(--colorBrandForeground1);
  outline-offset: 2px;
}
.swatch {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 2px solid transparent;
  border-radius: 50%;
  transition: border-color var(--durationFast) var(--curveEasyEase);
}
.swatch::before { content: ''; width: 18px; height: 18px; border-radius: 50%; background: var(--swatch); }
.theme-choice:hover .swatch { border-color: var(--colorNeutralStrokeAccessible); }
.theme-choice :checked + .swatch { border-color: var(--colorBrandForeground1); }

@media (max-width: 570px) {
  .settings { padding-inline: 14px; }
}
@media (max-width: 460px) {
  .setting-row { grid-template-columns: minmax(0, 1fr); justify-items: start; }
}
</style>

<script setup lang="ts">
import { Accessibility, BadgeCheck, Check, Contrast, MessageCircle, Monitor, Moon, Palette, Rows3, Sun, Type } from '@lucide/vue'
import { brandAccents, Card, colorModes, RadioGroup, RadioGroupItem, Slider, Switch, Tabs, TabsList, TabsTrigger, useTheme } from '@satoriapp/ui'
import PreviewLake from './PreviewLake.vue'

const { mode, dark, brand, reduceMotion, systemReducedMotion, textSize, spacing, showPlatformBadges } = useTheme()
const modeIcons = { system: Monitor, light: Sun, dark: Moon }
const spacings = { compact: 'Compact', default: 'Default', roomy: 'Roomy' }
</script>

<template>
  <div class="app-body @container min-h-0 flex-1 overflow-auto bg-sidebar dark:bg-background/60">
    <div class="mx-auto grid max-w-265 grid-cols-1 gap-6 px-6 py-5 @min-[800px]:grid-cols-[1.18fr_1fr] @max-sm:px-3.5">
      <div class="@container grid min-w-0 grid-cols-1 gap-5 self-start">
        <section aria-labelledby="appearance-title">
          <h3 id="appearance-title" class="mb-2 text-base font-medium">Appearance</h3>
          <Card class="gap-0 divide-y px-4 py-0">
            <div class="setting">
              <span class="caption" id="color-mode"><Contrast />Theme</span>
              <Tabs v-model="mode">
                <TabsList aria-labelledby="color-mode">
                  <TabsTrigger v-for="(label, value) in colorModes" :key="value" :value="value" class="@max-[270px]:px-1 @max-[240px]:gap-1 @max-[240px]:text-xs">
                    <component :is="modeIcons[value]" class="size-4 @max-[240px]:size-3" aria-hidden="true" />{{ label }}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
            <div class="setting">
              <div class="caption">
                <Palette />
                <div><span id="brand-accent">Brand accent</span><p class="text-xs font-normal text-muted-foreground">{{ brandAccents[brand].label }}</p></div>
              </div>
              <RadioGroup v-model="brand" name="brand-accent" orientation="horizontal" aria-labelledby="brand-accent" class="flex w-auto gap-2">
                <RadioGroupItem v-for="(accent, value) in brandAccents" :key="value" :value="value"
                  :title="accent.label" :aria-label="accent.label" :style="{ backgroundColor: accent.color }"
                  class="size-6 items-center justify-center border-0 after:inset-0" />
              </RadioGroup>
            </div>
            <div class="setting">
              <div class="caption">
                <Accessibility />
                <div>
                  <label for="reduce-motion">Reduce motion</label>
                  <p v-if="systemReducedMotion" id="system-motion" class="text-xs font-normal text-muted-foreground">On in system settings</p>
                </div>
              </div>
              <Switch id="reduce-motion" :model-value="systemReducedMotion || reduceMotion" :disabled="systemReducedMotion"
                :aria-describedby="systemReducedMotion ? 'system-motion' : undefined" @update:model-value="reduceMotion = $event" />
            </div>
          </Card>
        </section>
        <section aria-labelledby="chat-title">
          <h3 id="chat-title" class="mb-2 text-base font-medium">Chat</h3>
          <Card class="gap-0 divide-y px-4 py-0">
            <div class="setting">
              <span id="text-size" class="caption"><Type />Text size</span>
              <div class="flex w-[min(100%,14rem)] items-center gap-3">
                <Slider :model-value="[textSize]" :min="12" :max="20" aria-labelledby="text-size" :aria-valuetext="`${textSize} px`"
                  class="h-8 flex-1" @update:model-value="value => { if (value) textSize = value[0] }" />
                <output class="w-11 text-end text-muted-foreground tabular-nums">{{ textSize }} px</output>
              </div>
            </div>
            <div class="setting">
              <span class="caption" id="chat-spacing"><Rows3 />Spacing</span>
              <Tabs v-model="spacing">
                <TabsList aria-labelledby="chat-spacing">
                  <TabsTrigger v-for="(label, value) in spacings" :key="value" :value="value" class="@max-[240px]:px-1 @max-[240px]:text-xs">{{ label }}</TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
            <div class="setting">
              <label class="caption" for="platform-badges"><BadgeCheck />Platform badges</label>
              <Switch id="platform-badges" v-model="showPlatformBadges" />
            </div>
          </Card>
        </section>
      </div>

      <section class="flex min-w-0 flex-col" aria-labelledby="preview-title">
        <h3 id="preview-title" class="mb-2 text-base font-medium">Chat preview</h3>
        <Card class="flex-1 justify-center gap-0 px-5">
          <div class="today flex items-center justify-center gap-3 text-xs text-muted-foreground">Today</div>
          <div class="flex gap-2.5">
            <div class="relative size-8.5 shrink-0" aria-hidden="true">
              <svg viewBox="0 0 48 48" fill="none" class="rounded-full bg-[#ffd1ad]">
                <path fill="#50343e" d="M4 46Q8 40 8 25 7 5 24 5 42 5 40 26 41 38 45 45Z" />
                <path fill="#e76953" d="M5 52Q10 35 24 35T45 51Z" />
                <path fill="#ffb384" d="M20 33V39Q24 43 28 39V32Z" />
                <path fill="#ffce9d" d="M10 24Q8 19 13 20 18 20 24 13 29 19 35 19 41 18 38 25L36 27Q34 36 24 36 14 36 12 27Z" />
                <ellipse fill="#48333f" cx="19" cy="24" rx="1.25" ry="1.8" />
                <ellipse fill="#48333f" cx="30.5" cy="24" rx="1.25" ry="1.8" />
                <path d="M22.5 29Q24.5 31.5 27 29" stroke="#bb564e" stroke-width="1.3" stroke-linecap="round" />
                <path fill="#ffc757" d="M10 12 12 15 15 15 13 18 13 21 10 19 7 21 7 17 5 15 9 15Z" />
              </svg>
              <span v-if="showPlatformBadges" class="content-in absolute -right-0.5 -bottom-0.5 grid size-4.5 place-items-center rounded-full border-2 border-card bg-card text-primary dark:text-chart-1">
                <MessageCircle class="size-3" />
              </span>
            </div>
            <div class="flex min-w-0 flex-1 flex-col items-start gap-1.25">
              <div class="message rounded-2xl rounded-bl-sm bg-muted">
                <strong class="block text-xs font-semibold">Mina</strong>
                Look what I found!<time>10:24</time>
              </div>
              <div class="relative w-full max-w-[clamp(226px,24vw,284px)] overflow-hidden rounded-2xl rounded-tl-sm">
                <PreviewLake :dark="dark" />
                <time class="absolute right-1.5 bottom-1.5 rounded-full bg-black/45 px-1.5 text-[11px] leading-4.5 text-white">10:24</time>
              </div>
            </div>
          </div>
          <div class="flex items-end justify-end gap-2.5 pt-(--chat-group-gap) transition-[padding] duration-220 ease-(--ease-smooth)">
            <div class="message rounded-2xl rounded-br-sm border-primary/20 bg-primary/10 dark:bg-primary/20">
              <span class="sr-only">You: </span>Let's go this weekend.<time>10:25<Check class="size-3.5" /></time>
            </div>
            <svg viewBox="0 0 48 48" aria-hidden="true" class="size-8.5 shrink-0 rounded-full bg-[#b8d4ef]">
              <path fill="#d47b3f" d="M8 36 6 10Q6 6 10 9L21 16 29 16 40 9Q44 6 43 12L40 35 24 44Z" />
              <path fill="#ffdbb3" d="M9 14 18 20 11 23ZM40 14 31 20 38 23Z" />
              <path fill="#f09f55" d="M5 32Q11 13 24 14 38 13 44 32L25 43Z" />
              <path fill="#ffefdc" d="M4 30Q17 26 24 35 31 26 45 30L31 42 24 44 17 42Z" />
              <g fill="#393347"><circle cx="17" cy="26" r="1.8" /><circle cx="32" cy="26" r="1.8" /><path d="M20 33Q24 31.5 28 33L25 36H23Z" /></g>
            </svg>
          </div>
        </Card>
      </section>
      <div class="slot-stack col-span-full"><sad-slot name="settings.appearance" /></div>
    </div>
  </div>
</template>

<style scoped>
.setting, .caption { display: flex; align-items: center; gap: .75rem; }
.setting { min-height: 3.875rem; justify-content: space-between; flex-wrap: wrap; padding-block: .75rem; }
.caption { font-weight: 500; }
.caption svg { width: 1.125rem; height: 1.125rem; }
.today { margin-bottom: 1.25rem; }
.today::before, .today::after { content: ''; flex: 1; max-width: 88px; border-top: 1px solid var(--border); }
.message {
  display: flow-root;
  max-width: 100%;
  padding: var(--chat-bubble-padding-y) 12px;
  border-width: 1px;
  font-size: var(--chat-font-size);
  overflow-wrap: anywhere;
  transition: padding 220ms var(--ease-smooth), background-color 150ms;
}
.message time {
  display: inline-flex;
  float: right;
  align-items: center;
  gap: 3px;
  margin-inline-start: 11px;
  margin-top: calc(var(--chat-font-size) * 1.4 - 15px);
  font-size: 11px;
  line-height: 15px;
  color: var(--muted-foreground);
}
</style>

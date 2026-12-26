<script setup lang="ts">
import { File } from '@lucide/vue'
import { useResizeObserver } from '@vueuse/core'
import { onScopeDispose, useTemplateRef, watch } from 'vue'
import { ScopedComponent, useNavigation } from '../composables/context.ts'
import { useActivePage, usePages } from '../composables/pages.ts'
import { useTheme } from '../composables/theme.ts'
import { Button } from './ui/button'

const pages = usePages()
const active = useActivePage()
const navigate = useNavigation()
const track = useTemplateRef('track')
const actions = useTemplateRef('actions')
const indicator = useTemplateRef('indicator')
const { reducedMotion } = useTheme()
let center = 0, target = 0, velocity = 0, frame = 0, previousTime = 0

function paint() {
  const stretch = 1 + Math.min(Math.abs(velocity) * .22, .75)
  indicator.value!.style.transform = `translateY(${center}px) scaleY(${stretch})`
}

function move(now: number) {
  frame = 0
  if (!indicator.value) return
  // Exact critically damped step in ms. A new target keeps both position and velocity.
  const dt = Math.max(0, now - previousTime)
  previousTime = now
  const rate = .035
  const offset = center - target
  const drift = (velocity + rate * offset) * dt
  const decay = Math.exp(-rate * dt)
  center = target + (offset + drift) * decay
  velocity = (velocity - rate * drift) * decay
  if (Math.abs(center - target) < .05 && Math.abs(velocity) < .003) {
    center = target
    velocity = 0
  } else {
    frame = requestAnimationFrame(move)
  }
  paint()
}

function position(animate: boolean) {
  const rail = track.value
  const bar = indicator.value
  const button = rail?.querySelector<HTMLButtonElement>(':scope > [aria-current="page"]')
  if (!rail || !bar || !button) return

  target = button.offsetTop + button.offsetHeight / 2
  button.scrollIntoView({ block: 'nearest' })
  if (!animate || reducedMotion.value) {
    cancelAnimationFrame(frame)
    frame = velocity = 0
    center = target
    paint()
  } else if (!frame) {
    previousTime = performance.now()
    frame = requestAnimationFrame(move)
  }
}

useResizeObserver([track, actions], () => position(false))
onScopeDispose(() => cancelAnimationFrame(frame))
watch(reducedMotion, () => position(false))
watch([active, pages], ([, list], [previous, oldList]) => {
  position(!!previous && list === oldList)
}, { flush: 'post' })
</script>

<template>
  <nav v-if="pages.length" aria-label="Pages" class="w-18 shrink-0 overflow-y-auto px-1 transition-opacity [scrollbar-width:none]">
    <div ref="track" class="relative flex min-h-full flex-col gap-1">
      <Button
        v-for="page in pages" :key="page.key" type="button" variant="ghost"
        class="group relative h-[58px] w-full overflow-hidden rounded-xl border-0 p-1 text-[11px] leading-3.5 font-normal text-foreground/75 hover:bg-foreground/5 active:bg-foreground/10 focus-visible:ring-inset aria-[current=page]:bg-foreground/10 aria-[current=page]:text-sidebar-primary"
        :class="{ 'mt-auto': page.placement === 'bottom' }"
        :aria-current="active === page ? 'page' : undefined"
        :aria-label="page.title" :title="page.title" @click="navigate(page.path)"
      >
        <span class="flex w-full flex-col items-center gap-1 transition-transform duration-260 ease-(--ease-snappy) group-aria-[current=page]:translate-y-2.25">
          <span class="grid size-6 transition-transform duration-220 ease-(--ease-snappy) motion-safe:group-active:scale-90 group-active:duration-70" aria-hidden="true">
            <ScopedComponent :ctx="page.ctx" :component="page.icon ?? File" :bindings="{
              class: ['col-start-1 row-start-1 size-6 transition-opacity', { 'opacity-0': active === page && page.activeIcon }],
            }" />
            <ScopedComponent v-if="page.activeIcon" :ctx="page.ctx" :component="page.activeIcon" :bindings="{
              class: 'col-start-1 row-start-1 size-6 opacity-0 transition-opacity group-aria-[current=page]:opacity-100',
            }" />
          </span>
          <span class="w-full truncate transition-opacity group-aria-[current=page]:opacity-0">{{ page.title }}</span>
        </span>
        <span class="slot-badge absolute end-1 top-1 max-w-6" inert>
          <sad-slot name="navigation.badge" :page-id="page.id" :path="page.path" :active="active === page" />
        </span>
      </Button>
      <div ref="actions" class="slot-stack max-h-[25vh] justify-items-center">
        <sad-slot name="navigation.actions" />
      </div>
      <span ref="indicator" class="pointer-events-none absolute start-0 -top-3 h-6 w-1 rounded-full bg-sidebar-primary" aria-hidden="true" />
    </div>
  </nav>
</template>

<style scoped>
.mt-auto + .mt-auto { margin-block-start: 0; }
</style>

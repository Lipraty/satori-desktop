<script setup lang="ts">
import { File } from '@lucide/vue'
import { useResizeObserver } from '@vueuse/core'
import { useTemplateRef, watch } from 'vue'
import { ScopedComponent, useNavigation } from '../composables/context.ts'
import { useActivePage, usePages } from '../composables/pages.ts'
import { Button } from './ui/button'

const pages = usePages()
const active = useActivePage()
const navigate = useNavigation()
const track = useTemplateRef('track')
const indicator = useTemplateRef('indicator')

function position(animate: boolean) {
  const rail = track.value
  const bar = indicator.value
  const button = rail?.querySelector<HTMLButtonElement>('[aria-current="page"]')
  if (!rail || !bar || !button) return

  const center = button.offsetTop + button.offsetHeight / 2
  const down = animate && center > bar.offsetTop + bar.offsetHeight / 2
  button.scrollIntoView({ block: 'nearest' })
  // Delay the trailing edge. CSS retargets both edges from their current positions.
  bar.style.transition = animate
    ? `top 160ms ease ${down ? 60 : 0}ms, bottom 160ms ease ${down ? 0 : 60}ms`
    : 'none'
  bar.style.top = `${center - 12}px`
  bar.style.bottom = `calc(100% - ${center + 12}px)`
}

useResizeObserver(track, () => position(false))
watch([active, pages], ([, list], [previous, oldList]) => {
  position(!!previous && list === oldList)
}, { flush: 'post' })
</script>

<template>
  <nav v-if="pages.length" aria-label="Pages" class="w-18 shrink-0 overflow-y-auto px-1 transition-opacity [scrollbar-width:none]">
    <div ref="track" class="relative flex min-h-full flex-col gap-1">
      <Button
        v-for="page in pages" :key="page.key" type="button" variant="ghost"
        class="group h-[58px] w-full overflow-hidden rounded-xl border-0 p-1 text-[11px] leading-3.5 font-normal text-foreground/75 transition-colors hover:bg-foreground/5 active:translate-y-0 active:bg-foreground/10 focus-visible:ring-inset dark:hover:bg-foreground/5 aria-[current=page]:bg-foreground/10 aria-[current=page]:text-sidebar-primary aria-[current=page]:hover:bg-foreground/15"
        :class="{ 'mt-auto': page.placement === 'bottom' }"
        :aria-current="active === page ? 'page' : undefined"
        :aria-label="page.title" :title="page.title" @click="navigate(page.path)"
      >
        <span class="flex w-full flex-col items-center gap-1 transition-transform duration-200 ease-out group-aria-[current=page]:translate-y-2.25">
          <span class="grid size-6 transition-transform group-active:scale-90" aria-hidden="true">
            <ScopedComponent :ctx="page.ctx" :component="page.icon ?? File" :bindings="{
              class: ['col-start-1 row-start-1 size-6 transition-opacity duration-200 ease-out', { 'opacity-0': active === page && page.activeIcon }],
            }" />
            <ScopedComponent v-if="page.activeIcon" :ctx="page.ctx" :component="page.activeIcon" :bindings="{
              class: 'col-start-1 row-start-1 size-6 opacity-0 transition-opacity duration-200 ease-out group-aria-[current=page]:opacity-100',
            }" />
          </span>
          <span class="w-full truncate transition-opacity duration-200 ease-out group-aria-[current=page]:opacity-0">{{ page.title }}</span>
        </span>
      </Button>
      <span ref="indicator" class="pointer-events-none absolute start-0 w-1 rounded-full bg-sidebar-primary motion-reduce:transition-none!" aria-hidden="true" />
    </div>
  </nav>
</template>

<style scoped>
.mt-auto + .mt-auto { margin-block-start: 0; }
</style>

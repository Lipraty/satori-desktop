<script setup lang="ts">
import { Button } from '@satoriapp/ui'
import { TooltipContent, TooltipPortal, TooltipRoot, TooltipTrigger } from 'reka-ui'

defineOptions({ inheritAttrs: false })
defineProps<{ label: string, hint?: string }>()
</script>

<template>
  <TooltipRoot disable-hoverable-content>
    <TooltipTrigger as-child>
      <Button type="button" variant="ghost" size="icon-sm" class="disabled:pointer-events-auto disabled:cursor-not-allowed" :aria-label="label" v-bind="$attrs">
        <slot />
      </Button>
    </TooltipTrigger>
    <TooltipPortal>
      <TooltipContent :side-offset="6" :collision-padding="8" :class="$style.tip"
        class="pointer-events-none z-50 max-w-[min(17rem,90vw)] rounded-lg bg-foreground px-2.5 py-1.5 text-xs leading-4 text-background shadow-sm [overflow-wrap:anywhere]">
        {{ hint ?? label }}
      </TooltipContent>
    </TooltipPortal>
  </TooltipRoot>
</template>

<style module>
.tip[data-state="delayed-open"] {
  transform-origin: var(--reka-tooltip-content-transform-origin);
  transition: opacity 125ms ease-out, scale 150ms var(--ease-smooth);
  @starting-style { opacity: 0; scale: .96; }
}
</style>

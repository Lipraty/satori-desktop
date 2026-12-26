<script setup lang="ts">
import type { TabsListProps } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import type { TabsListVariants } from '.'
import { reactiveOmit } from '@vueuse/core'
import { cn } from 'cn'
import { TabsIndicator, TabsList } from 'reka-ui'
import { tabsListVariants } from '.'

const props = withDefaults(defineProps<TabsListProps & {
  class?: HTMLAttributes['class']
  variant?: TabsListVariants['variant']
}>(), {
  variant: 'default',
})

const delegatedProps = reactiveOmit(props, 'class', 'variant')
</script>

<template>
  <TabsList
    data-slot="tabs-list"
    :data-variant="variant"
    v-bind="delegatedProps"
    :class="cn(tabsListVariants({ variant }), 'relative isolate', props.class)"
  >
    <TabsIndicator
      aria-hidden="true" data-slot="tabs-indicator"
      class="indicator pointer-events-none absolute -z-10"
      :class="variant === 'line' ? 'line rounded-full bg-primary' : 'rounded-full border border-transparent bg-background dark:border-input dark:bg-input/30'"
    />
    <slot />
  </TabsList>
</template>

<style scoped>
.indicator {
  left: 0;
  width: var(--reka-tabs-indicator-size);
  height: var(--reka-tabs-indicator-thickness);
  translate: var(--reka-tabs-indicator-position) 0;
  transition: translate 260ms var(--ease-smooth), width 260ms var(--ease-smooth), height 260ms var(--ease-smooth);
}
.line {
  left: var(--line-inset, 0px);
  bottom: 0;
  width: calc(var(--reka-tabs-indicator-size) - 2 * var(--line-inset, 0px));
  height: var(--line-height, 2px);
}
[aria-orientation="vertical"] > .indicator {
  top: 0;
  left: auto;
  width: var(--reka-tabs-indicator-thickness);
  height: var(--reka-tabs-indicator-size);
  translate: 0 var(--reka-tabs-indicator-position);
  border-radius: var(--radius-xl);
}
[aria-orientation="vertical"] > .line {
  right: 0;
  width: 2px;
}
</style>

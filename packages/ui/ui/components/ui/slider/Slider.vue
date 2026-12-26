<script setup lang="ts">
import type { SliderRootEmits, SliderRootProps } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import { reactiveOmit } from '@vueuse/core'
import { cn } from 'cn'
import { SliderRange, SliderRoot, SliderThumb, SliderTrack, useForwardPropsEmits } from 'reka-ui'

const props = defineProps<SliderRootProps & {
  class?: HTMLAttributes['class']
  ariaLabelledby?: string
  ariaValuetext?: string
}>()
const emits = defineEmits<SliderRootEmits>()
const delegated = reactiveOmit(props, 'class', 'ariaLabelledby', 'ariaValuetext')
const forwarded = useForwardPropsEmits(delegated, emits)
</script>

<template>
  <SliderRoot
    v-slot="{ modelValue }"
    data-slot="slider"
    v-bind="forwarded"
    :class="cn('relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-40 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col', props.class)"
  >
    <SliderTrack data-slot="slider-track" class="relative grow overflow-hidden rounded-4xl bg-muted data-[orientation=horizontal]:h-3 data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-3">
      <SliderRange data-slot="slider-range" class="absolute bg-primary select-none data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full" />
    </SliderTrack>
    <SliderThumb v-for="(_, index) in modelValue" :key="index" data-slot="slider-thumb"
      :aria-labelledby="ariaLabelledby" :aria-valuetext="ariaValuetext"
      class="block size-4 shrink-0 rounded-4xl border border-primary bg-white shadow-sm ring-ring/50 transition-colors select-none hover:ring-4 focus-visible:ring-4 focus-visible:outline-hidden disabled:pointer-events-none disabled:opacity-50" />
  </SliderRoot>
</template>

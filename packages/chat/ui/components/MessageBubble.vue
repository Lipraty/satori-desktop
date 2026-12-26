<script lang="ts">
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
</script>

<script setup lang="ts">
import MessageContent from '@satoriapp/element/browser'
import type { Universal } from '@satoriapp/protocol'

defineProps<{
  own: boolean
  joinedAbove?: boolean
  joinedBelow?: boolean
  author?: string
  message?: Universal.Message
  lookupMessage?: (id: string, channelId?: string) => { author?: string, content: string, seq?: string } | undefined
}>()
const emit = defineEmits<{ locate: [seq: string] }>()
</script>

<template>
  <div
    class="bubble relative min-w-0 max-w-[65%] rounded-2xl border px-3 py-(--chat-bubble-padding-y) [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-[760px]:max-w-[calc(100%-2.75rem)]"
    :class="[
      own ? 'origin-bottom-right border-primary/20 bg-primary/10 dark:bg-primary/20' : 'origin-bottom-left bg-muted/60',
      joinedAbove && (own ? 'rounded-tr-sm' : 'rounded-tl-sm'),
      joinedBelow && (own ? 'rounded-br-sm' : 'rounded-bl-sm'),
    ]"
  >
    <strong v-if="author" class="block text-xs font-medium text-primary dark:text-chart-1">{{ author }}</strong>
    <MessageContent
      v-if="message" class="body relative flow-root text-(length:--chat-font-size)" :content="message.content ?? ''" :lookup-message="lookupMessage"
      @locate="emit('locate', $event)"
    >
      <template #trailing>
        <time
          v-if="(message.createdAt ?? message.timestamp) !== undefined" class="float-end ms-3 select-none whitespace-nowrap text-xs leading-5 text-muted-foreground"
          :datetime="new Date((message.createdAt ?? message.timestamp)!).toISOString()"
        >{{ timeFormat.format(message.createdAt ?? message.timestamp) }}</time>
      </template>
    </MessageContent>
    <slot v-else />
    <div class="slot-overlay rounded-[inherit]"><slot name="overlay" /></div>
  </div>
</template>

<style scoped>
:root.reduce-motion .bubble:focus { outline: 2px solid var(--primary); }
.bubble:has(> :is([data-element="img"], [data-element="video"]) :is(img, video)) { padding: 4px; }
.body:is([data-element="img"], [data-element="video"]):has(img, video) {
  width: fit-content;
  max-width: 100%;

  & > time {
    position: absolute;
    right: 6px;
    bottom: 6px;
    margin: 0;
    line-height: 1rem;
    padding: 2px 7px;
    border-radius: 999px;
    color: white;
    background: rgb(0 0 0 / 55%);
    pointer-events: none;
  }
}
.body[data-element="video"]:is(:hover, :focus-within) > time { opacity: 0; }
</style>

<script setup lang="ts">
import { FileText, Paperclip, Send, Smile, X } from '@lucide/vue'
import { Button, Popover, PopoverContent, PopoverTrigger, Textarea } from '@satoriapp/ui'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ChannelTarget } from '../../shared/protocol.ts'

const props = defineProps<{
  conversation: ChannelTarget
  modelValue: string
  attachments: readonly File[]
  reply?: { id: string, author: string, preview: string }
  disabled: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [value: string]
  'add-files': [files: File[]]
  'remove-file': [index: number]
  'clear-reply': []
  send: []
}>()

const model = computed({
  get: () => props.modelValue,
  set: (value: string) => emit('update:modelValue', value),
})
const canSend = computed(() => !props.disabled && (!!props.modelValue.trim() || props.attachments.length > 0))
const input = ref<{ $el: HTMLTextAreaElement } | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const emojiOpen = ref(false)
const emojis = [
  '😀', '😃', '😄', '😁', '😆', '😂', '🙂', '😉',
  '😊', '😍', '😘', '😎', '🤔', '😢', '😭', '😮',
  '😅', '😌', '🤗', '🙃', '😴', '🙏', '👍', '👎',
  '👏', '🎉', '❤️', '💔', '🔥', '✅', '👀', '💯',
]

let composing = false
let compositionTimer: ReturnType<typeof setTimeout> | undefined

function beginComposition() {
  clearTimeout(compositionTimer)
  composing = true
}

function endComposition() {
  clearTimeout(compositionTimer)
  compositionTimer = setTimeout(() => { composing = false }, 0)
}

function focusInput() {
  input.value?.$el.focus({ preventScroll: true })
}
defineExpose({ focus: focusInput })

function submit() {
  if (!canSend.value) return
  emit('send')
  focusInput()
}

function submitOnEnter(event: KeyboardEvent) {
  if (event.shiftKey || event.isComposing || composing || event.keyCode === 229) return
  event.preventDefault()
  submit()
}

function addFiles(files: File[]) {
  if (!props.disabled && input.value && files.length) emit('add-files', files)
}

function chooseFiles(event: Event) {
  const element = event.target as HTMLInputElement
  if (element.files) addFiles(Array.from(element.files))
  element.value = ''
}

function insert(text: string) {
  const element = input.value?.$el
  if (!element || props.disabled) return
  const start = element.selectionStart
  model.value = element.value.slice(0, start) + text + element.value.slice(element.selectionEnd)
  emojiOpen.value = false
  const position = start + text.length
  void nextTick(() => {
    focusInput()
    input.value?.$el.setSelectionRange(position, position)
  })
}

const bindings = computed(() => ({ conversation: props.conversation, disabled: props.disabled, insert }))

watch([() => props.reply, () => props.attachments], (_, __, cleanup) => {
  // Menu selection runs before Reka releases its focus trap. Don't wait for the exit animation.
  const frame = requestAnimationFrame(focusInput)
  cleanup(() => cancelAnimationFrame(frame))
})
watch(() => props.disabled, disabled => { if (disabled) emojiOpen.value = false })
onBeforeUnmount(() => clearTimeout(compositionTimer))
</script>

<template>
  <div class="min-w-0 shrink-0">
    <div class="slot-stack max-h-[min(28cqh,16rem)]">
      <slot name="top" v-bind="bindings" />
    </div>
    <Transition name="expand">
      <div v-if="reply" class="flow-root">
        <div class="mb-1.5 flex items-center gap-2 rounded-xl border-s-2 border-primary bg-muted px-2 py-1.5" aria-label="Reply preview">
          <div class="min-w-0 flex-1">
            <div class="truncate text-xs text-muted-foreground">Replying to <strong>{{ reply.author }}</strong></div>
            <div class="truncate text-xs text-muted-foreground" :title="reply.preview">{{ reply.preview }}</div>
          </div>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Cancel reply" title="Cancel reply" :disabled="disabled" @click="emit('clear-reply')">
            <X aria-hidden="true" />
          </Button>
        </div>
      </div>
    </Transition>
    <Transition name="expand">
      <div v-if="attachments.length" class="flow-root">
        <ul class="mb-1.5 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto" aria-label="Attachments">
          <li v-for="(file, index) in attachments" :key="index" class="flex max-w-full items-center gap-1.5 rounded-xl border bg-muted px-2 py-0.5">
            <FileText class="size-4 shrink-0" aria-hidden="true" />
            <span class="max-w-60 min-w-0 truncate text-sm" :title="file.name">{{ file.name }}</span>
            <Button
              type="button" variant="ghost" size="icon-xs" :aria-label="`Remove ${file.name}`" :title="`Remove ${file.name}`"
              :disabled="disabled" @click="emit('remove-file', index)"
            ><X aria-hidden="true" /></Button>
          </li>
        </ul>
      </div>
    </Transition>

    <div class="controls flex min-w-0 items-end gap-2">
      <div class="tools flex max-w-[45%] items-center gap-0.5 rounded-full border bg-card p-1.5" role="group" aria-label="Message tools">
        <div class="slot-actions max-h-8">
          <sad-slot name="composer.toolbar" v-bind="bindings" :add-files="addFiles" />
        </div>
        <Popover v-model:open="emojiOpen">
          <PopoverTrigger as-child>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Choose emoji" title="Choose emoji" :disabled="disabled">
              <Smile class="size-5" aria-hidden="true" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            class="w-[min(280px,calc(100vw-16px))] gap-0 p-1.5" side="top" align="start" :side-offset="8" :collision-padding="8"
            aria-label="Choose an emoji"
          >
            <div class="grid grid-cols-8 gap-0.5">
              <Button
                v-for="emoji in emojis" :key="emoji" type="button" variant="ghost" size="icon-sm" class="text-xl"
                :aria-label="`Insert ${emoji}`" :disabled="disabled" @click="insert(emoji)"
              >{{ emoji }}</Button>
            </div>
          </PopoverContent>
        </Popover>
        <Button
          type="button" variant="ghost" size="icon-sm" aria-label="Attach files" title="Attach images or files"
          :disabled="disabled" @click="fileInput?.click()"
        ><Paperclip class="size-5" aria-hidden="true" /></Button>
        <input ref="fileInput" type="file" multiple hidden :disabled="disabled" @change="chooseFiles">
      </div>

      <div class="flex min-w-0 flex-1 items-end gap-1 rounded-[1.5rem] border bg-card p-1.5 pl-4 transition-colors focus-within:border-ring">
        <div class="slot-actions max-h-8 max-w-[20%]">
          <sad-slot name="composer.prefix" v-bind="bindings" />
        </div>
        <div class="relative min-w-0 flex-1">
          <label for="chat-message" class="sr-only">Message</label>
          <Textarea
            id="chat-message" ref="input" :model-value="model" rows="1" placeholder="Type a message" :disabled="disabled"
            class="min-h-8 max-h-36 w-full min-w-0 border-0 bg-transparent px-0 py-1.5 text-sm focus-visible:ring-0"
            @update:model-value="model = String($event)"
            @keydown.enter="submitOnEnter" @compositionstart="beginComposition" @compositionend="endComposition"
          />
          <div class="slot-overlay">
            <sad-slot name="composer.overlay" single v-bind="bindings" :text="model" />
          </div>
        </div>
        <div class="slot-actions max-h-8 max-w-[20%]">
          <sad-slot name="composer.suffix" v-bind="bindings" :text="model" />
        </div>
        <Button type="button" size="icon-sm" class="rounded-full" aria-label="Send" title="Send" :disabled="!canSend" @click="submit">
          <Send class="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
    <div class="slot-stack max-h-[min(12cqh,5rem)]">
      <sad-slot name="composer.bottom" v-bind="bindings" :text="model" />
    </div>
  </div>
</template>

<style scoped>
@container (width < 24rem) {
  .controls:has(.slot-actions:not(:empty)) {
    flex-direction: column;
    align-items: stretch;
  }
  .tools { max-width: 100%; width: fit-content; }
}
</style>

<script setup lang="ts">
import { FluentIcon } from '@satoriapp/ui'
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  modelValue: string
  attachments: readonly File[]
  reply?: { id: string, author: string, preview: string }
  busy: boolean
  disabled: boolean
  portalTarget?: HTMLElement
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
const canSend = computed(() => !props.disabled && !props.busy && (!!props.modelValue.trim() || props.attachments.length > 0))
const input = ref<HTMLTextAreaElement | null>(null)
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
let emojiCaret: number | undefined
let resizeObserver: ResizeObserver | undefined

function resizeInput() {
  const element = input.value
  if (!element) return
  element.style.height = 'auto'
  element.style.height = `${Math.min(element.scrollHeight, 144)}px`
}

function beginComposition() {
  clearTimeout(compositionTimer)
  composing = true
}

function endComposition() {
  clearTimeout(compositionTimer)
  compositionTimer = setTimeout(() => { composing = false }, 0)
}

function submit() {
  if (canSend.value) emit('send')
}

function submitOnEnter(event: KeyboardEvent) {
  if (event.shiftKey || event.isComposing || composing || event.keyCode === 229) return
  event.preventDefault()
  submit()
}

function addFiles(event: Event) {
  const element = event.target as HTMLInputElement
  if (!props.disabled && element.files?.length) emit('add-files', Array.from(element.files))
  element.value = ''
}

function insertEmoji(emoji: string) {
  const element = input.value
  if (!element || props.disabled) return
  const start = element.selectionStart
  const end = element.selectionEnd
  model.value = element.value.slice(0, start) + emoji + element.value.slice(end)
  emojiCaret = start + emoji.length
  emojiOpen.value = false
}

function restoreEmojiFocus(event: Event) {
  if (emojiCaret === undefined) return
  const position = emojiCaret
  emojiCaret = undefined
  event.preventDefault()
  void nextTick(() => {
    const element = input.value
    if (!element || props.disabled) return
    element.focus()
    element.setSelectionRange(position, position)
  })
}

watch(() => props.modelValue, resizeInput, { flush: 'post' })
watch(() => props.disabled, disabled => { if (disabled) emojiOpen.value = false })
onMounted(() => {
  resizeInput()
  let width = -1
  resizeObserver = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === width) return
    width = entry.contentRect.width
    resizeInput()
  })
  resizeObserver.observe(input.value!)
})
onBeforeUnmount(() => {
  clearTimeout(compositionTimer)
  resizeObserver?.disconnect()
})
</script>

<template>
  <form class="message-composer" :aria-busy="busy" @submit.prevent="submit">
    <div class="composer-toolbar" aria-label="Message tools">
      <slot name="tools" />
      <PopoverRoot v-model:open="emojiOpen">
        <PopoverTrigger as-child>
          <button type="button" class="tool-button" aria-label="Choose emoji" title="Choose emoji" :disabled="disabled">
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
              <circle cx="12" cy="12" r="9" />
              <circle cx="9" cy="10" r=".8" fill="currentColor" stroke="none" />
              <circle cx="15" cy="10" r=".8" fill="currentColor" stroke="none" />
              <path d="M8 14.5a4.5 4.5 0 0 0 8 0" />
            </svg>
          </button>
        </PopoverTrigger>
        <PopoverPortal :to="portalTarget">
          <PopoverContent
            class="emoji-picker" side="top" align="start" :side-offset="8" :collision-padding="8"
            aria-label="Choose an emoji" @close-auto-focus="restoreEmojiFocus"
          >
            <div class="emoji-grid">
              <button
                v-for="emoji in emojis" :key="emoji" type="button" class="emoji-option"
                :aria-label="`Insert ${emoji}`" :disabled="disabled" @click="insertEmoji(emoji)"
              >{{ emoji }}</button>
            </div>
          </PopoverContent>
        </PopoverPortal>
      </PopoverRoot>
      <button
        type="button" class="tool-button" aria-label="Attach files" title="Attach images or files"
        :disabled="disabled" @click="fileInput?.click()"
      ><FluentIcon name="FolderOpen" :size="20" /></button>
      <input ref="fileInput" type="file" multiple hidden :disabled="disabled" @change="addFiles">
    </div>

    <div class="composer-box">
      <div v-if="reply" class="reply-preview" aria-label="Reply preview">
        <div class="reply-details">
          <div class="reply-heading">Replying to <strong>{{ reply.author }}</strong></div>
          <div class="reply-text" :title="reply.preview">{{ reply.preview }}</div>
        </div>
        <button type="button" class="remove-button" aria-label="Cancel reply" title="Cancel reply" :disabled="disabled" @click="emit('clear-reply')">×</button>
      </div>
      <ul v-if="attachments.length" class="attachment-list" aria-label="Attachments">
        <li v-for="(file, index) in attachments" :key="index" class="attachment">
          <FluentIcon name="Document" :size="16" />
          <span class="attachment-name" :title="file.name">{{ file.name }}</span>
          <button
            type="button" class="remove-button" :aria-label="`Remove ${file.name}`" :title="`Remove ${file.name}`"
            :disabled="disabled" @click="emit('remove-file', index)"
          >×</button>
        </li>
      </ul>
      <div class="input-row">
        <label for="chat-message" class="fluent-visually-hidden">Message</label>
        <textarea
          id="chat-message" ref="input" v-model="model" rows="1" placeholder="Type a message" :disabled="disabled"
          @keydown.enter="submitOnEnter" @compositionstart="beginComposition" @compositionend="endComposition"
          @input="composing && resizeInput()"
        />
        <button type="submit" class="fluent-button fluent-button--brand send-button" aria-label="Send" title="Send" :disabled="!canSend">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 3.5 21 12 3 20.5 5.5 12 3 3.5ZM5.5 12H21" />
          </svg>
        </button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.message-composer {
  --composer-control-radius: 16px;
  --composer-control-size: calc(var(--composer-control-radius) + var(--composer-control-radius));
  --composer-control-padding: 3px;
  --composer-capsule-radius: calc(var(--composer-control-radius) + var(--composer-control-padding) + 1px);
  display: flex;
  flex: none;
  align-items: flex-end;
  gap: 8px;
  min-width: 0;
  margin: 0 12px 12px;
}
.composer-toolbar {
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
  max-width: max(calc(2 * var(--composer-control-size) + 10px), calc(100% - var(--composer-control-size) - 10ch - 24px));
  padding: var(--composer-control-padding);
  border: 1px solid var(--colorNeutralStroke2);
  border-radius: var(--composer-capsule-radius);
  background: var(--colorNeutralBackground1);
  box-shadow: var(--shadow1);
}
.tool-button {
  display: grid;
  flex: none;
  place-items: center;
  width: var(--composer-control-size);
  height: var(--composer-control-size);
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--colorNeutralForeground2);
}
button.tool-button:enabled:hover, .remove-button:enabled:hover, .emoji-option:enabled:hover { background: var(--colorNeutralBackgroundHover); }
button.tool-button:disabled, .remove-button:disabled, .emoji-option:disabled { opacity: .5; cursor: default; }
.emoji-picker {
  z-index: 20;
  width: min(280px, calc(100vw - 16px));
  padding: 6px;
  border: 1px solid var(--colorNeutralStroke2);
  border-radius: var(--borderRadiusLarge);
  background: var(--colorNeutralBackground1);
  box-shadow: var(--shadow1);
}
.emoji-grid { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 2px; }
.emoji-option { min-width: 0; height: 32px; padding: 0; border: 0; border-radius: var(--borderRadiusMedium); background: transparent; font-size: 20px; line-height: 1; }
.composer-box { flex: 1 1 0; min-width: 0; }
.input-row:focus-within { border-color: var(--colorBrandStroke1); }
.reply-preview { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; padding: 6px 8px; border-inline-start: 3px solid var(--colorBrandStroke1); border-radius: var(--borderRadiusMedium); background: var(--colorNeutralBackground2); }
.reply-details { flex: 1; min-width: 0; }
.reply-heading, .reply-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.reply-heading { color: var(--colorNeutralForeground2); font-size: var(--fontSizeBase200); line-height: var(--lineHeightBase200); }
.reply-text { color: var(--colorNeutralForeground3); }
.attachment-list { display: flex; flex-wrap: wrap; gap: 6px; max-height: 96px; overflow-y: auto; margin: 0 0 8px; padding: 0; list-style: none; }
.attachment { display: flex; align-items: center; gap: 6px; max-width: 100%; padding: 3px 4px 3px 8px; border: 1px solid var(--colorNeutralStroke2); border-radius: var(--borderRadiusMedium); background: var(--colorNeutralBackground2); }
.attachment-name { min-width: 0; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.remove-button { display: grid; flex: none; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--colorNeutralForeground3); font-size: 20px; line-height: 1; }
.input-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: var(--composer-control-padding);
  border: 1px solid var(--colorNeutralStroke1);
  border-radius: var(--composer-capsule-radius);
  background: var(--colorNeutralBackground1);
}
.input-row textarea { flex: 1; min-width: 0; min-height: 32px; max-height: 144px; overflow-y: auto; padding: 5px 4px; border: 0; background: transparent; line-height: var(--lineHeightBase300); resize: none; }
.input-row textarea:focus-visible { outline: none; }
.input-row textarea::placeholder, .input-row textarea:disabled { color: var(--colorNeutralForeground4); }
.send-button { flex: none; width: var(--composer-control-size); height: var(--composer-control-size); padding: 0; border-radius: 50%; }
</style>

<script setup lang="ts">
import { Minus, Plus, X } from '@lucide/vue'
import { Input, NativeSelect, NativeSelectOption, Switch } from '@satoriapp/ui'
import Schema from 'schemastery'
import { computed, h, nextTick, useId, useTemplateRef } from 'vue'
import { isMaskedSecret } from '../../shared/protocol.ts'
import IconButton from './IconButton.vue'

const props = defineProps<{
  schema?: unknown
  node?: Schema
  modelValue?: unknown
  label?: string
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>()

const id = useId()
const source = computed(() => props.node ?? new Schema(props.schema as Partial<Schema>))
const node = computed(() => {
  let schema = source.value
  // A transform validates the original input shape; don't run its callback here.
  while (schema.type === 'transform' && schema.inner && schema.meta.role !== 'secret') schema = schema.inner
  return schema
})
const meta = computed(() => ({ ...node.value.meta, ...source.value.meta }))
const secret = computed(() => meta.value.role === 'secret')
const value = computed(() => props.modelValue === undefined ? meta.value.default : props.modelValue)
const secretHint = computed(() => secret.value && (value.value === null || isMaskedSecret(value.value)))
const description = computed(() => {
  const text = meta.value.description
  return typeof text === 'string' ? text : text?.en ?? text?.['']
})
function Description() {
  return h('p', { id: `${id}-description`, class: 'mt-0.5 text-xs text-pretty text-muted-foreground' },
    description.value?.split(/`([^`\n]+)`/).map((text, i) => i % 2 ? h('code', { class: 'text-foreground/75' }, text) : text))
}
const object = computed(() => value.value && typeof value.value === 'object' && !Array.isArray(value.value)
  ? value.value as Record<string, unknown> : {})
const fields = computed(() => {
  const schema = node.value
  if (schema.type === 'object') return schema.dict
  if (schema.type === 'intersect' && schema.list?.every(child => child.type === 'object')) {
    return Object.assign({}, ...schema.list.map(child => child.dict)) as Record<string, Schema>
  }
})
const items = computed<unknown[]>(() => Array.isArray(value.value) ? value.value : [])
const options = computed(() => node.value.type === 'const' ? [node.value]
  : node.value.type === 'union' && node.value.list?.every(option => option.type === 'const') ? node.value.list : undefined)
const selected = computed(() => options.value?.findIndex(option => Object.is(option.value, value.value)) ?? -1)
const itemSchema = computed(() => {
  const inner = node.value.type === 'array' ? node.value.inner : undefined
  if (inner && (['string', 'number', 'boolean', 'const'].includes(inner.type)
    || inner.type === 'union' && inner.list?.every(option => option.type === 'const'))) return inner
})

function setField(key: string, next: unknown) {
  emit('update:modelValue', { ...object.value, [key]: next })
}

const list = useTemplateRef('list')

function focusItem(index: number) {
  void nextTick(() => {
    const rows = list.value?.querySelectorAll<HTMLElement>('.schema-row')
    const row = rows?.[index] ?? rows?.[index - 1]
    const control = row?.querySelector<HTMLElement>('input, select, [role="switch"]') ?? list.value?.querySelector('button')
    const target = row ?? control
    target?.scrollIntoView({ block: 'nearest' })
    control?.focus({ preventScroll: true })
  })
}

function setItem(index: number, next: unknown) {
  const list = items.value.slice()
  list[index] = next
  emit('update:modelValue', list)
}

function addItem() {
  const inner = itemSchema.value!
  const initial = inner.meta.default ?? (inner.type === 'number' ? inner.meta.min ?? 0
    : inner.type === 'boolean' ? false : inner.type === 'const' ? inner.value
    : inner.type === 'union' ? inner.list?.[0]?.value : '')
  const index = items.value.length
  emit('update:modelValue', [...items.value, initial])
  focusItem(index)
}

function removeItem(index: number) {
  emit('update:modelValue', items.value.filter((_, i) => i !== index))
  focusItem(index)
}

function readInput(event: Event) {
  const input = event.target as HTMLInputElement
  if (node.value.type === 'number' && !secret.value) {
    emit('update:modelValue', input.value === '' ? undefined : input.valueAsNumber)
  } else {
    emit('update:modelValue', secret.value && !input.value && isMaskedSecret(props.modelValue) ? props.modelValue : input.value)
  }
}
</script>

<template>
  <template v-if="!meta.hidden">
    <fieldset v-if="fields && !secret" class="schema-group min-w-0 border-0 p-0 [overflow-wrap:anywhere]" :disabled="disabled || meta.disabled">
      <legend v-if="label" class="pt-3 font-medium">{{ label }}</legend>
      <Description v-if="description" />
      <SchemaForm
        v-for="(child, key) in fields" :key="key" :node="child" :model-value="object[key]"
        :label="key" :disabled="disabled || meta.disabled" @update:model-value="setField(key, $event)"
      />
    </fieldset>
    <fieldset v-else-if="itemSchema && !secret" ref="list" class="schema-list min-w-0 border-0 p-0" :disabled="disabled || meta.disabled"
      :aria-labelledby="`${id}-label`" :aria-describedby="description ? `${id}-description` : undefined">
      <div class="flex items-center justify-between gap-5">
        <div>
          <span :id="`${id}-label`" class="font-medium">{{ label }}</span>
          <Description v-if="description" />
        </div>
        <IconButton variant="outline" :label="`Add ${label} item`"
          :disabled="disabled || meta.disabled || meta.max !== undefined && items.length >= meta.max" @click="addItem">
          <Plus />
        </IconButton>
      </div>
      <SchemaForm
        v-for="(item, index) in items" :key="index" :node="itemSchema" :model-value="item"
        :label="`Item ${index + 1}`" :disabled="disabled || meta.disabled" @update:model-value="setItem(index, $event)"
      >
        <IconButton :label="`Remove ${label} item ${index + 1}`" variant="outline"
          :disabled="disabled || meta.disabled || meta.min !== undefined && items.length <= meta.min"
          @click="removeItem(index)">
          <Minus />
        </IconButton>
      </SchemaForm>
    </fieldset>
    <div v-else class="schema-row grid items-center gap-x-5 gap-y-2" :class="{ compact: node.type === 'boolean' && !secret }">
      <div>
        <label :id="`${id}-label`" :for="id" class="font-medium">{{ label }}</label>
        <Description v-if="description" />
        <p v-if="secretHint" :id="`${id}-hint`" class="mt-0.5 text-xs text-muted-foreground">
          {{ value === null ? 'Will be cleared when saved.' : 'Leave blank to keep the current value.' }}
        </p>
      </div>
      <div class="flex min-w-0 items-center justify-end gap-2">
        <div v-if="secret || node.type === 'string' || node.type === 'number'" class="relative min-w-0 flex-1">
          <Input
            :id="id" :class="{ 'pr-10': secret }" :type="secret ? 'password' : node.type === 'number' ? 'number' : 'text'"
            :model-value="isMaskedSecret(value) ? '' : (value ?? '') as string | number" :disabled="disabled || meta.disabled"
            :placeholder="isMaskedSecret(value) ? 'Secret saved' : undefined" :autocomplete="secret ? 'new-password' : undefined"
            :aria-describedby="[description && `${id}-description`, secretHint && `${id}-hint`].filter(Boolean).join(' ') || undefined"
            :required="!secret && meta.required" :min="node.type === 'number' ? meta.min : undefined"
            :max="node.type === 'number' ? meta.max : undefined" :step="node.type === 'number' ? meta.step ?? 'any' : undefined"
            @input="readInput"
          />
          <IconButton v-if="secret" :label="`Clear ${label}`" class="absolute end-0.5 top-0.5 text-muted-foreground"
            :disabled="disabled || meta.disabled || value == null || value === ''" @click="emit('update:modelValue', null)">
            <X />
          </IconButton>
        </div>
        <Switch
          v-else-if="node.type === 'boolean'" :id="id" :model-value="value === true"
          :aria-labelledby="`${id}-label`" :aria-describedby="description ? `${id}-description` : undefined"
          :disabled="disabled || meta.disabled" @update:model-value="emit('update:modelValue', $event)"
        />
        <NativeSelect
          v-else-if="options" :id="id" class="min-w-0 flex-1" :model-value="selected < 0 ? '' : selected"
          :disabled="disabled || meta.disabled" :required="meta.required"
          :aria-describedby="description ? `${id}-description` : undefined"
          @update:model-value="emit('update:modelValue', options[Number($event)]?.value)"
        >
          <NativeSelectOption value="" disabled>Select an option</NativeSelectOption>
          <NativeSelectOption v-for="(option, index) in options" :key="index" :value="index">{{ option.value }}</NativeSelectOption>
        </NativeSelect>
        <p v-else class="text-xs text-muted-foreground">This field is not editable.</p>
        <slot />
      </div>
    </div>
  </template>
</template>

<style scoped>
.schema-group { container-type: inline-size; }
.schema-group > :is(.schema-row, .schema-list) { padding-block: var(--schema-row-padding, .5rem); }
.schema-group > :is(.schema-row, .schema-list, .schema-group):not(:last-child) { border-bottom: 1px solid var(--border); }
.schema-group > .schema-group { margin-inline-start: .75rem; }
.schema-list > .schema-row { margin-top: .5rem; scroll-margin-block: .5rem; }
.schema-list label { color: var(--muted-foreground); font-size: .8125rem; }
.schema-row { grid-template-columns: minmax(0, 1fr) clamp(12rem, 36%, 20rem); }
.schema-row.compact { grid-template-columns: minmax(0, 1fr) auto; }
@container (width < 28rem) {
  .schema-row { grid-template-columns: minmax(0, 1fr); }
}
</style>

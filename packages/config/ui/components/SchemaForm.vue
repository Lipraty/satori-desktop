<script setup lang="ts">
import { Button, Input, NativeSelect, NativeSelectOption, Switch } from '@satoriapp/ui'
import Schema from 'schemastery'
import { computed, useId } from 'vue'
import { isMaskedSecret } from '../../shared/protocol.ts'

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
const description = computed(() => {
  const text = meta.value.description
  return typeof text === 'string' ? text : text?.en ?? text?.['']
})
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
  emit('update:modelValue', [...items.value, initial])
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
    <fieldset v-if="fields && !secret" class="schema-group min-w-0 border-0 p-0" :disabled="disabled || meta.disabled">
      <legend v-if="label" class="pt-3 font-medium">{{ label }}</legend>
      <p v-if="description" class="mt-0.5 text-xs text-muted-foreground">{{ description }}</p>
      <SchemaForm
        v-for="(child, key) in fields" :key="key" :node="child" :model-value="object[key]"
        :label="key" :disabled="disabled || meta.disabled" @update:model-value="setField(key, $event)"
      />
    </fieldset>
    <fieldset v-else-if="itemSchema && !secret" class="schema-group schema-list min-w-0 border-0 border-b p-0 pb-2" :disabled="disabled || meta.disabled">
      <legend class="pt-3 font-medium">{{ label }}</legend>
      <p v-if="description" class="mt-0.5 text-xs text-muted-foreground">{{ description }}</p>
      <div v-for="(item, index) in items" :key="index" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
        <SchemaForm
          :node="itemSchema" :model-value="item" :label="`Item ${index + 1}`" :disabled="disabled || meta.disabled"
          @update:model-value="setItem(index, $event)"
        />
        <Button
          type="button" variant="outline" :aria-label="`Remove ${label} item ${index + 1}`"
          :disabled="disabled || meta.disabled || meta.min !== undefined && items.length <= meta.min"
          @click="emit('update:modelValue', items.filter((_, i) => i !== index))"
        >Remove</Button>
      </div>
      <Button
        type="button" variant="outline" class="mt-1.5" :aria-label="`Add ${label} item`"
        :disabled="disabled || meta.disabled || meta.max !== undefined && items.length >= meta.max" @click="addItem"
      >Add item</Button>
    </fieldset>
    <div v-else class="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-b py-1.5 @max-[460px]:grid-cols-1 max-[460px]:grid-cols-1">
      <div>
        <label :id="`${id}-label`" :for="id" class="font-medium">{{ label }}</label>
        <p v-if="description" :id="`${id}-description`" class="mt-0.5 text-xs text-muted-foreground">{{ description }}</p>
        <p v-if="secret" :id="`${id}-hint`" class="mt-0.5 text-xs text-muted-foreground">
          {{ value === null ? 'Will be cleared when saved.' : isMaskedSecret(value) ? 'Leave blank to keep the current value.' : 'Enter a new secret, or leave blank to keep the current value.' }}
        </p>
      </div>
      <div v-if="secret || node.type === 'string' || node.type === 'number'" class="flex min-w-0 max-w-full items-center gap-1.5">
        <Input
          :id="id" class="w-52 max-w-full" :type="secret ? 'password' : node.type === 'number' ? 'number' : 'text'"
          :model-value="isMaskedSecret(value) ? '' : (value ?? '') as string | number" :disabled="disabled || meta.disabled"
          :placeholder="isMaskedSecret(value) ? 'Secret saved' : undefined" :autocomplete="secret ? 'new-password' : undefined"
          :aria-describedby="[description && `${id}-description`, secret && `${id}-hint`].filter(Boolean).join(' ') || undefined"
          :required="!secret && meta.required" :min="node.type === 'number' ? meta.min : undefined"
          :max="node.type === 'number' ? meta.max : undefined" :step="node.type === 'number' ? meta.step ?? 'any' : undefined"
          @input="readInput"
        />
        <Button
          v-if="secret" type="button" variant="outline" :aria-label="`Clear ${label}`"
          :disabled="disabled || meta.disabled || value == null || value === ''" @click="emit('update:modelValue', null)"
        >Clear</Button>
      </div>
      <Switch
        v-else-if="node.type === 'boolean'" :id="id" :model-value="value === true"
        :aria-labelledby="`${id}-label`" :aria-describedby="description ? `${id}-description` : undefined"
        :disabled="disabled || meta.disabled" @update:model-value="emit('update:modelValue', $event)"
      />
      <NativeSelect
        v-else-if="options" :id="id" class="w-52 max-w-full" :model-value="selected < 0 ? '' : selected"
        :disabled="disabled || meta.disabled" :required="meta.required"
        :aria-describedby="description ? `${id}-description` : undefined"
        @update:model-value="emit('update:modelValue', options[Number($event)]?.value)"
      >
        <NativeSelectOption value="" disabled>Select an option</NativeSelectOption>
        <NativeSelectOption v-for="(option, index) in options" :key="index" :value="index">{{ option.value }}</NativeSelectOption>
      </NativeSelect>
      <p v-else class="text-xs text-muted-foreground">This field is not editable.</p>
    </div>
  </template>
</template>

<style scoped>
.schema-group .schema-group { margin-inline-start: 12px; }
</style>

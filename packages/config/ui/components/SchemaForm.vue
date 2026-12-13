<script setup lang="ts">
import { SwitchRoot, SwitchThumb } from 'reka-ui'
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
const node = computed(() => props.node ?? new Schema(props.schema as Partial<Schema>))
const meta = computed(() => node.value.meta)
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
    <fieldset v-if="fields && !secret" class="schema-group" :disabled="disabled || meta.disabled">
      <legend v-if="label">{{ label }}</legend>
      <p v-if="description" class="fluent-caption">{{ description }}</p>
      <SchemaForm
        v-for="(child, key) in fields" :key="key" :node="child" :model-value="object[key]"
        :label="key" :disabled="disabled || meta.disabled" @update:model-value="setField(key, $event)"
      />
    </fieldset>
    <fieldset v-else-if="itemSchema && !secret" class="schema-group schema-list" :disabled="disabled || meta.disabled">
      <legend>{{ label }}</legend>
      <p v-if="description" class="fluent-caption">{{ description }}</p>
      <div v-for="(item, index) in items" :key="index" class="schema-item">
        <SchemaForm
          :node="itemSchema" :model-value="item" :label="`Item ${index + 1}`" :disabled="disabled || meta.disabled"
          @update:model-value="setItem(index, $event)"
        />
        <button
          type="button" class="fluent-button" :aria-label="`Remove ${label} item ${index + 1}`"
          :disabled="meta.min !== undefined && items.length <= meta.min"
          @click="emit('update:modelValue', items.filter((_, i) => i !== index))"
        >Remove</button>
      </div>
      <button
        type="button" class="fluent-button" :aria-label="`Add ${label} item`"
        :disabled="meta.max !== undefined && items.length >= meta.max" @click="addItem"
      >Add item</button>
    </fieldset>
    <div v-else class="schema-row">
      <div>
        <label :id="`${id}-label`" :for="id">{{ label }}</label>
        <p v-if="description" :id="`${id}-description`" class="fluent-caption">{{ description }}</p>
        <p v-if="secret" :id="`${id}-hint`" class="fluent-caption">
          {{ value === null ? 'Will be cleared when saved.' : isMaskedSecret(value) ? 'Leave blank to keep the current value.' : 'Enter a new secret, or leave blank to keep the current value.' }}
        </p>
      </div>
      <div v-if="secret || node.type === 'string' || node.type === 'number'" class="schema-control">
        <input
          :id="id" class="schema-input" :type="secret ? 'password' : node.type === 'number' ? 'number' : 'text'"
          :value="isMaskedSecret(value) ? '' : value ?? ''" :disabled="disabled || meta.disabled"
          :placeholder="isMaskedSecret(value) ? 'Secret saved' : undefined" :autocomplete="secret ? 'new-password' : undefined"
          :aria-describedby="[description && `${id}-description`, secret && `${id}-hint`].filter(Boolean).join(' ') || undefined"
          :required="!secret && meta.required" :min="node.type === 'number' ? meta.min : undefined"
          :max="node.type === 'number' ? meta.max : undefined" :step="node.type === 'number' ? meta.step ?? 'any' : undefined"
          @input="readInput"
        >
        <button
          v-if="secret" type="button" class="fluent-button" :aria-label="`Clear ${label}`"
          :disabled="disabled || meta.disabled || value == null || value === ''" @click="emit('update:modelValue', null)"
        >Clear</button>
      </div>
      <SwitchRoot
        v-else-if="node.type === 'boolean'" :id="id" class="fluent-switch" :model-value="value === true"
        :aria-labelledby="`${id}-label`" :aria-describedby="description ? `${id}-description` : undefined"
        :disabled="disabled || meta.disabled" @update:model-value="emit('update:modelValue', $event)"
      ><SwitchThumb class="fluent-switch-thumb" /></SwitchRoot>
      <select
        v-else-if="options" :id="id" class="schema-input" :value="selected < 0 ? '' : selected"
        :disabled="disabled || meta.disabled" :required="meta.required"
        :aria-describedby="description ? `${id}-description` : undefined"
        @change="emit('update:modelValue', options[Number(($event.target as HTMLSelectElement).value)]?.value)"
      >
        <option value="" disabled>Select an option</option>
        <option v-for="(option, index) in options" :key="index" :value="index">{{ option.value }}</option>
      </select>
      <p v-else class="fluent-caption">This field is not editable.</p>
    </div>
  </template>
</template>

<style scoped>
.schema-group { min-inline-size: 0; margin: 0; padding: 0; border: 0; }
.schema-group > legend, .schema-row label { padding: 0; font-weight: var(--fontWeightSemibold); }
.schema-group > legend { padding-block-start: 12px; }
.schema-group .schema-group { margin-inline-start: 12px; }
.schema-row, .schema-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 4px 12px;
  align-items: center;
}
.schema-row { min-height: 44px; padding-block: 6px; border-block-end: 1px solid var(--colorNeutralStroke2); }
.schema-row, .schema-group, .schema-input { font-size: var(--fontSizeBase300); line-height: var(--lineHeightBase300); }
.schema-row p, .schema-group p { margin: 2px 0 0; }
.schema-row .fluent-caption, .schema-group .fluent-caption {
  font-size: var(--fontSizeBase200);
  line-height: var(--lineHeightBase200);
}
.schema-list { padding-block-end: 8px; border-block-end: 1px solid var(--colorNeutralStroke2); }
.schema-list > button { margin-block-start: 6px; }
.schema-control { display: flex; align-items: center; gap: 6px; min-width: 0; }
.schema-input {
  inline-size: min(13rem, 100%);
  min-inline-size: 0;
  min-block-size: 32px;
  padding: 4px 8px;
  border: 1px solid var(--colorNeutralStroke1);
  border-block-end-color: var(--colorNeutralStrokeAccessible);
  border-radius: var(--borderRadiusMedium);
  background: var(--colorNeutralBackground1);
}
.schema-input:disabled { background: var(--colorNeutralBackground5); color: var(--colorNeutralForeground4); }
@media (max-width: 460px) {
  .schema-row { grid-template-columns: minmax(0, 1fr); justify-items: start; }
}
</style>

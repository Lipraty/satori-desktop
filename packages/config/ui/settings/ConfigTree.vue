<script setup lang="ts">
import { ArrowRight, ChevronRight, FolderPlus, Network, Plus, Puzzle, Search } from '@lucide/vue'
import { Alert, AlertDescription, Button, Dialog, DialogContent, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Input, useNavigation, usePages } from '@satoriapp/ui'
import { TooltipProvider, TreeItem, TreeRoot } from 'reka-ui'
import { computed, ref, shallowRef, watch } from 'vue'
import { filterEntries } from '../editor.ts'
import { useConfigTree } from '../useConfigEditor.ts'
import PluginDetail from './PluginDetail.vue'
import StatusDot from './StatusDot.vue'

const editor = useConfigTree()
const { retry, snapshot, snapshotError, saveError, mutationError, busy, index, config, isolate } = editor
const selectedId = ref('')
const selected = computed(() => snapshotError.value ? undefined
  : index.value.byId.get(selectedId.value) ?? index.value.children.get(null)?.[0])
defineExpose({ editor, selected })
const pages = usePages()
const navigate = useNavigation()
const network = computed(() => pages.value.find(page => page.id === 'network'))
const expanded = ref<string[]>([])
const searchExpanded = ref<string[]>([])
const search = ref('')
const picker = shallowRef<{ parent?: string }>()
const addButton = ref<InstanceType<typeof Button>>()
const query = computed(() => search.value.trim().toLowerCase())
const visible = computed(() => query.value ? filterEntries(index.value.children, query.value) : index.value.children)
const treeExpansion = computed({
  get: () => query.value ? searchExpanded.value : expanded.value,
  set: value => { if (query.value) searchExpanded.value = value; else expanded.value = value },
})
watch(query, () => { searchExpanded.value = [...visible.value.keys()].filter(key => key !== null) })
const catalog = computed(() => snapshot.value?.catalog.filter(plugin => !plugin.adapter && !plugin.isGroup) ?? [])
const pickerGroup = computed(() => picker.value?.parent ? index.value.byId.get(picker.value.parent) : undefined)

function create(name: string, isGroup: boolean, parent?: string) {
  return editor.create(name, isGroup, parent, id => {
    picker.value = undefined
    search.value = ''
    if (parent) {
      const { byId } = index.value
      const groups = new Set(expanded.value)
      for (let ancestor: string | null | undefined = parent; ancestor; ancestor = byId.get(ancestor)?.parent) groups.add(ancestor)
      expanded.value = [...groups]
    }
    selectedId.value = id
  })
}
</script>

<template>
  <Alert v-if="saveError" variant="destructive" class="m-3 w-auto shrink-0">
    <AlertDescription>{{ saveError }}</AlertDescription>
  </Alert>
  <div v-if="snapshot && !snapshotError" class="content-in grid min-h-0 flex-1 grid-cols-[minmax(260px,280px)_minmax(0,1fr)] max-[760px]:grid-cols-1 max-[760px]:grid-rows-[minmax(140px,38%)_minmax(0,1fr)]">
    <aside class="flex min-h-0 min-w-0 flex-col border-r max-[760px]:border-r-0 max-[760px]:border-b" aria-label="My Plugins">
      <header class="flex shrink-0 items-center gap-2 border-b p-3 max-[760px]:p-2">
        <div class="relative min-w-0 flex-1">
          <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input v-model="search" class="pl-9" type="search" aria-label="Search plugins" placeholder="Search plugins" />
        </div>
        <DropdownMenu :modal="false">
          <DropdownMenuTrigger as-child>
            <Button ref="addButton" type="button" variant="outline" size="icon" aria-label="Add" title="Add" :disabled="busy || !!saveError"><Plus /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="shadow-md">
            <DropdownMenuItem :disabled="!!saveError" @select="picker = {}"><Puzzle />Add Plugin</DropdownMenuItem>
            <DropdownMenuItem :disabled="!!saveError" @select="create('@cordisjs/group', true)"><FolderPlus />Add Group</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <Alert v-if="!picker && !saveError && mutationError && !mutationError.id" variant="destructive">
          <AlertDescription>{{ mutationError.message }}</AlertDescription>
        </Alert>
        <TreeRoot
          v-if="visible.get(null)?.length" v-slot="{ flattenItems }" v-model:expanded="treeExpansion"
          aria-label="Configured plugins" class="grid grid-cols-1 gap-1" :items="visible.get(null)" selection-behavior="replace"
          :get-key="entry => entry.id" :get-children="entry => visible.get(entry.id)"
          :model-value="selected" @update:model-value="selectedId = $event.id"
        >
          <TreeItem
            v-for="item in flattenItems" :key="item._id" v-slot="{ isExpanded, isSelected }" v-bind="item.bind"
            class="relative flex min-h-12 cursor-pointer items-center gap-2.5 rounded-lg py-1.5 pr-3 transition-colors outline-none not-aria-selected:hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 aria-selected:bg-primary/10 dark:aria-selected:bg-primary/20"
            :style="{ paddingInlineStart: `${12 + (item.level - 1) * 16}px` }"
          >
            <span v-if="isSelected" class="absolute start-0 h-6 w-0.75 rounded-full bg-primary" aria-hidden="true" />
            <StatusDot :state="item.value.state" class="mt-1.5 self-start" />
            <span class="grid min-w-0 flex-1" :title="item.value.name">
              <span class="truncate leading-5" :class="{ 'font-medium': isSelected || item.value.isGroup }">{{ item.value.label ?? item.value.name }}</span>
              <code class="truncate text-xs text-muted-foreground">{{ item.value.id }}</code>
            </span>
            <span v-if="item.value.adapter && network" class="text-xs text-muted-foreground">Network</span>
            <span class="sr-only">{{ item.value.state }}</span>
            <span v-if="config.values.has(item.value.id) || isolate.values.has(item.value.id)" class="size-1.5 shrink-0 rounded-full bg-primary dark:bg-chart-1" title="Unsaved changes">
              <span class="sr-only">Unsaved changes</span>
            </span>
            <ChevronRight v-if="item.hasChildren" class="size-4 shrink-0 text-muted-foreground transition-transform duration-220 ease-(--ease-smooth)" :class="{ 'rotate-90': isExpanded }" aria-hidden="true" />
          </TreeItem>
        </TreeRoot>
        <p v-else class="p-3 text-xs text-muted-foreground">{{ query ? 'No matching entries.' : 'No plugins or groups yet.' }}</p>
      </div>
      <Dialog :open="!!picker" @update:open="open => { if (!open) picker = undefined }">
        <DialogContent :aria-describedby="undefined" @close-auto-focus.prevent="addButton?.$el.focus()">
          <DialogTitle>{{ pickerGroup ? `Add to ${pickerGroup.label ?? pickerGroup.name}` : 'Add Plugin' }}</DialogTitle>
          <Alert v-if="saveError || mutationError && !mutationError.id" variant="destructive"><AlertDescription>{{ saveError ?? mutationError?.message }}</AlertDescription></Alert>
          <p v-if="!catalog.length" class="text-sm text-muted-foreground">No plugins are available to add.</p>
          <ul v-else class="max-h-[60vh] overflow-y-auto" aria-label="Plugin catalog">
            <li v-for="plugin in catalog" :key="plugin.name">
              <Button type="button" variant="ghost" class="h-auto min-h-9 w-full flex-col items-start gap-0.5 whitespace-normal rounded-lg px-2 py-1.5 text-left"
                :disabled="busy || !!saveError" @click="create(plugin.name, false, picker?.parent)">
                <strong class="break-all font-medium">{{ plugin.label ?? plugin.name }}</strong>
                <code v-if="plugin.label && plugin.label !== plugin.name" class="break-all text-xs text-muted-foreground">{{ plugin.name }}</code>
                <span class="text-xs text-muted-foreground">{{ plugin.provides.length ? `Provides ${plugin.provides.join(', ')}` : 'No provided services' }}</span>
              </Button>
            </li>
          </ul>
        </DialogContent>
      </Dialog>
    </aside>
    <article v-if="selected?.adapter" class="content-in flex min-h-0 min-w-0 overflow-auto p-6 text-center" :aria-label="`${selected.label ?? selected.name} chat network`">
      <div class="m-auto flex max-w-xs flex-col items-center">
        <Network class="mb-4 size-9 text-primary" :stroke-width="1.5" aria-hidden="true" />
        <h3 class="text-lg font-medium">Chat Network</h3>
        <p class="mt-1 text-sm text-muted-foreground">
          {{ network ? 'Manage your accounts and settings for this network.' : 'Network is unavailable.' }}
        </p>
        <Button v-if="network" type="button" class="mt-5" @click="navigate(network.path, { adapterId: selected.id })">
          Go to Network <ArrowRight aria-hidden="true" />
        </Button>
      </div>
    </article>
    <TooltipProvider v-else-if="selected" :delay-duration="350" ignore-non-keyboard-focus>
      <PluginDetail :key="`${selected.id}/${selected.name}`" :entry="selected" :editor="editor"
        :services="snapshot.services" @add-plugin="parent => picker = { parent }" />
    </TooltipProvider>
    <p v-else class="p-3 text-xs text-muted-foreground">Select a plugin or group to inspect it.</p>
  </div>
  <div v-else-if="snapshotError" class="space-y-3 p-3">
    <Alert variant="destructive"><AlertDescription>{{ snapshotError }}</AlertDescription></Alert>
    <Button type="button" variant="outline" :disabled="busy" @click="retry">Retry</Button>
  </div>
  <p v-else class="loading-status p-3 text-xs text-muted-foreground" role="status">Loading plugins…</p>
</template>

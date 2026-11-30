<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { Layers, Search, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useWorkspaceState } from '@/state/workspace'
import { spaces, spaceOf } from '@/workspaces'
import ModuleIcon from './ModuleIcon.vue'

const props = defineProps<{ selected: string }>()
const { modules } = useWorkspaceState()
const dialog = ref<HTMLDialogElement>()
const query = ref('')
const hits = computed(() => modules.value.filter(m => [m.title, ...m.entries].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())))
function openSearch() {
  query.value = ''
  if (!dialog.value?.open) dialog.value?.showModal()
  nextTick(() => document.getElementById('global-search')?.focus())
}
function shortcut(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch() }
}
onMounted(() => window.addEventListener('keydown', shortcut))
onUnmounted(() => window.removeEventListener('keydown', shortcut))
</script>
<template>
  <header class="border-b bg-card">
    <div class="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 px-4 sm:px-6 lg:flex-nowrap lg:gap-x-8 xl:px-10">
      <a href="#overview" aria-label="智能体工作台首页" class="flex h-14 shrink-0 items-center gap-2.5 text-lg font-semibold tracking-tight lg:h-16">
        <span class="grid h-8 w-8 place-items-center rounded-[9px] bg-foreground text-white"><Layers class="h-[19px] w-[19px]" aria-hidden="true" /></span>智能体工作台
      </a>
      <nav aria-label="工作区" class="order-last flex w-full gap-1 overflow-x-auto lg:order-none lg:h-16 lg:w-auto lg:gap-3">
        <a v-for="space in spaces" :key="space.title" :href="'#'+space.ids[0]" class="flex shrink-0 items-center border-b-2 px-2.5 py-2.5 font-medium"
          :aria-current="spaceOf(selected) === space ? 'true' : undefined"
          :class="spaceOf(selected) === space ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'">{{ space.title }}</a>
      </nav>
      <Button variant="outline" size="sm" aria-label="搜索全部模块" class="ml-auto gap-2 bg-card text-muted-foreground" @click="openSearch">
        <Search aria-hidden="true" /><span>搜索模块</span><kbd class="ml-2 hidden rounded border bg-muted px-1.5 text-[11px] lg:inline">Ctrl K</kbd>
      </Button>
    </div>
  </header>
  <dialog ref="dialog" aria-label="搜索模块" class="mt-[12vh] w-[min(92vw,520px)] rounded-xl border bg-card p-0 text-foreground shadow-xl backdrop:bg-foreground/25"
    @click="($event.target === dialog) && dialog?.close()">
    <div class="flex items-center gap-2 border-b p-3"><Search class="h-5 w-5 shrink-0 text-muted-foreground" />
      <Input id="global-search" v-model="query" type="search" aria-label="搜索模块或能力" placeholder="搜索模块或能力" class="border-0 shadow-none" />
      <Button size="icon" variant="ghost" aria-label="关闭搜索" @click="dialog?.close()"><X /></Button>
    </div>
    <div class="max-h-[52vh] overflow-y-auto p-2">
      <a v-for="item in hits" :key="item.id" :href="'#'+item.id" class="flex items-center gap-3 rounded-md px-3 py-2.5 hover:bg-accent focus-visible:bg-accent"
        @click="dialog?.close()"><ModuleIcon :id="item.id" class="h-4 w-4 text-primary" /><span>{{ item.title }}</span>
        <span class="ml-auto text-xs text-muted-foreground">{{ spaceOf(item.id)?.title }}</span></a>
      <p v-if="!hits.length" class="p-5 text-center text-muted-foreground">无匹配模块</p>
    </div>
  </dialog>
</template>

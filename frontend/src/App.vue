<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ChevronRight, RotateCw } from '@lucide/vue'
import { provideWorkspaceState } from '@/state/workspace'
import { spaceOf, members } from './workspaces'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import WorkspacePanel from '@/components/WorkspacePanel.vue'
import PlatformHeader from '@/components/PlatformHeader.vue'
import ModuleIcon from '@/components/ModuleIcon.vue'
import Overview from './Overview.vue'
import ChatView from './views/ChatView.vue'
import WorkflowView from './views/WorkflowView.vue'
import OperationsView from './views/OperationsView.vue'
import ResourceList from './views/ResourceList.vue'
import KnowledgeView from './views/KnowledgeView.vue'
import ConnectionView from './views/ConnectionView.vue'
import PlatformSettings from './views/PlatformSettings.vue'

const { modules, services, plugin, loading, error, updated, refresh } = provideWorkspaceState()
const selected = ref(location.hash.slice(1) || 'overview')
const current = computed(() => modules.value.find(m => m.id === selected.value))
const space = computed(() => spaceOf(selected.value))
const siblings = computed(() => space.value ? members(space.value.ids, modules.value) : [])
function navigate() {
  selected.value = location.hash.slice(1) || 'overview'
  window.scrollTo(0,0)
}
function selectModule(e: Event) { location.hash = (e.target as HTMLSelectElement).value }
onMounted(() => { window.addEventListener('hashchange',navigate); refresh() })
onUnmounted(() => window.removeEventListener('hashchange',navigate))
</script>
<template>
  <a href="#content" class="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:bg-card focus:p-3"
    @click.prevent="($refs.main as HTMLElement)?.focus()">跳至主内容</a>
  <PlatformHeader :selected="selected" />
  <div class="mx-auto max-w-[1600px]" :class="space && selected!=='overview' ? 'lg:grid lg:grid-cols-[200px_minmax(0,1fr)] xl:grid-cols-[216px_minmax(0,1fr)]' : ''">
    <aside v-if="space && selected!=='overview'" class="border-b bg-card lg:min-h-[calc(100vh-65px)] lg:border-b-0 lg:border-r">
      <div class="flex items-center gap-3 px-4 py-2 lg:hidden"><label for="current-module" class="text-xs text-muted-foreground">{{ space.title }}</label>
        <select id="current-module" class="field flex-1" :value="selected" @change="selectModule"><option v-for="item in siblings" :key="item.id" :value="item.id">{{ item.title }}</option></select>
      </div>
      <nav aria-label="当前工作区模块" class="hidden px-3 py-6 lg:block">
        <h2 class="mb-3 px-3 text-xs font-medium text-muted-foreground">{{ space.title }}</h2>
        <a v-for="item in siblings" :key="item.id" :href="'#'+item.id" :aria-current="item.id===selected?'page':undefined"
          class="mb-1 flex min-h-10 items-center gap-2.5 rounded-lg px-3"
          :class="item.id===selected?'bg-accent font-semibold text-accent-foreground':'text-secondary-foreground hover:bg-muted'">
          <ModuleIcon :id="item.id" class="h-4 w-4" />{{ item.title }}
        </a>
      </nav>
    </aside>
    <main id="content" ref="main" tabindex="-1" class="workspace-page min-w-0 outline-none" :class="selected==='overview'?'max-w-[1400px]':''">
      <p v-if="loading && !modules.length" role="status">正在加载工作台…</p>
      <WorkspacePanel v-else-if="error" title="无法加载工作台" role="alert"><p class="mb-4 text-muted-foreground">{{ error }}</p><Button @click="refresh">重新连接</Button></WorkspacePanel>
      <template v-else-if="current">
        <div class="flex flex-wrap items-end justify-between gap-3">
          <div><div class="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <a href="#overview" class="hover:text-primary">内网工作区</a><ChevronRight class="h-3 w-3" />{{ space?.title || current.group }}</div>
            <h1 class="text-2xl font-semibold tracking-tight md:text-[30px] md:leading-10">{{ current.title }}</h1></div>
          <div v-if="selected==='overview'" class="flex items-center gap-3"><span class="text-xs text-muted-foreground">更新于 {{ updated }}</span>
            <Button variant="outline" size="sm" :disabled="loading" @click="refresh"><RotateCw />{{ loading?'刷新中':'刷新' }}</Button></div>
          <Badge v-else variant="secondary">{{ current.stage }}</Badge>
        </div>
        <Overview v-if="selected==='overview' && services" :services="services" />
        <ChatView v-else-if="selected==='chat'" />
        <WorkflowView v-else-if="selected==='workflow'" />
        <OperationsView v-else-if="selected==='collaboration'||selected==='automation'" :board="selected==='collaboration'" />
        <KnowledgeView v-else-if="selected==='knowledge' && services" :configured="services.knowledge_configured" />
        <ConnectionView v-else-if="selected==='connectors' && plugin" :plugin="plugin" />
        <PlatformSettings v-else-if="selected==='platform' && services" :configured="services.model_configured" />
        <ResourceList v-else :key="selected" :item="current" />
      </template>
      <div v-else class="space-y-4"><h1 class="text-2xl font-semibold">模块不存在</h1><Button as="a" href="#overview">返回工作台概览</Button></div>
    </main>
  </div>
</template>

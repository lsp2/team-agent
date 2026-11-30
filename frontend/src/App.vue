<script setup lang="ts">
import {computed, onMounted, onUnmounted, ref} from 'vue'
import {readApi, type WorkspaceModule, type IntegrationStatus, type ConnectorStatus} from './api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import WorkspacePanel from '@/components/WorkspacePanel.vue'
import Overview from './Overview.vue'

const modules = ref<WorkspaceModule[]>([])
const services = ref<IntegrationStatus>()
const plugin = ref<ConnectorStatus>()
const selected = ref(location.hash.slice(1) || 'overview')
const filter = ref('')
const error = ref('')
const loading = ref(true)
const menuOpen = ref(false)
const current = computed(() => modules.value.find(m => m.id === selected.value))
const groups = computed(() => Array.from(new Set(modules.value.map(m => m.group))))
const filtered = computed(() => modules.value.filter(m => (m.title + m.entries.join(' ')).includes(filter.value.trim())))
function navigate() {
  selected.value = location.hash.slice(1) || 'overview'
  menuOpen.value = false
  document.getElementById('content')?.scrollTo(0, 0)
}
async function refresh() {
  loading.value = true
  error.value = ''
  try {
    const [catalog, status, connector] = await Promise.all([
      readApi<WorkspaceModule[]>('modules'), readApi<IntegrationStatus>('integrations/status'),
      readApi<ConnectorStatus>('connectors/local')
    ])
    modules.value = catalog
    services.value = status
    plugin.value = connector
  } catch (e) { error.value = e instanceof Error ? e.message : '服务连接失败' }
  finally { loading.value = false }
}
onMounted(() => { window.addEventListener('hashchange', navigate); refresh() })
onUnmounted(() => window.removeEventListener('hashchange', navigate))
</script>
<template>
  <div class="h-screen md:grid md:grid-cols-[218px_minmax(0,1fr)] xl:grid-cols-[240px_minmax(0,1fr)]">
    <aside id="module-sidebar" :class="menuOpen ? 'flex' : 'hidden'"
      class="fixed inset-y-0 left-0 top-14 z-20 w-60 flex-col bg-sidebar px-4 pt-5 text-white shadow-md md:static md:flex md:w-auto md:min-h-0 md:shadow-none">
      <a href="#overview" class="mb-6 hidden items-center gap-3 px-2 text-xl font-semibold md:flex">
        <span aria-hidden="true" class="flex h-9 w-9 -rotate-3 items-center justify-center gap-[3px] rounded-lg bg-sidebar-active">
          <i v-for="height in ['h-3','h-5','h-3']" :class="height" class="w-[3px] rounded-full bg-primary"></i>
        </span>智能体工作台
      </a>
      <Input v-model="filter" type="search" placeholder="查找模块" aria-label="查找模块"
        class="mb-2 border-white/25 bg-white/5 text-white placeholder:text-sidebar-muted focus-visible:ring-sidebar-active" />
      <nav aria-label="模块导航" class="min-h-0 flex-1 overflow-auto pb-6">
        <section v-for="group in groups" :key="group" v-show="filtered.some(m => m.group === group)">
          <h2 class="mb-2 mt-5 px-3 text-xs font-medium tracking-wide text-sidebar-muted">{{ group }}</h2>
          <a v-for="item in filtered.filter(m => m.group === group)" :key="item.id" :href="'#' + item.id"
            :aria-current="item.id === selected ? 'page' : undefined"
            class="my-0.5 flex items-center justify-between rounded-md px-3 py-1.5 text-sm focus-visible:outline-sidebar-active"
            :class="item.id === selected ? 'bg-sidebar-active font-semibold text-primary' : 'hover:bg-sidebar-hover'">
            {{ item.title }}<span v-if="item.id === selected" aria-hidden="true" class="h-1.5 w-1.5 rounded-full bg-primary"></span>
          </a>
        </section>
        <p v-if="filter && !filtered.length" class="p-3 text-sm text-sidebar-muted">无匹配模块</p>
      </nav>
    </aside>
    <main id="content" class="h-screen overflow-auto">
      <header class="flex h-14 items-center justify-between border-b bg-card px-[4%] text-sm text-muted-foreground md:h-16">
        <div class="flex items-center gap-3">
          <Button variant="outline" size="sm" class="menu md:hidden" aria-controls="module-sidebar"
            :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">导航</Button>
          <span>工作空间</span><span aria-hidden="true" class="text-input">/</span>{{ current?.group || '工作台' }}
        </div>
        <span class="flex items-center gap-2"><i class="h-2 w-2 rounded-full bg-primary"></i>内网工作区</span>
      </header>
      <div class="mx-auto max-w-[1450px] space-y-4 px-[4%] pb-12 pt-7">
        <p v-if="loading" role="status">正在加载工作台…</p>
        <WorkspacePanel v-else-if="error" title="无法加载工作台" role="alert">
          <p class="mb-3">{{ error }}</p><Button @click="refresh">重新连接</Button>
        </WorkspacePanel>
        <template v-else-if="current">
          <div class="flex items-center gap-4 pb-2">
            <h1 class="text-3xl font-bold tracking-tight">{{ current.title }}</h1>
            <Badge v-if="selected !== 'overview'" variant="secondary">{{ current.stage }}</Badge>
          </div>
          <Overview v-if="selected === 'overview' && services" :modules="modules" :services="services" />
          <template v-else>
            <WorkspacePanel v-if="selected === 'connectors'" title="本地化插件">
              <dl class="space-y-3">
                <div v-for="provider in plugin?.providers" :key="provider" class="flex items-center justify-between">
                  <dt>{{ provider === 'desktop' ? '桌面客户端' : '浏览器扩展' }}</dt>
                  <dd><Badge variant="secondary">{{ plugin?.enabled ? '已启用' : '未接入' }}</Badge></dd>
                </div>
              </dl>
            </WorkspacePanel>
            <WorkspacePanel v-if="selected === 'platform' || selected === 'knowledge'" title="服务配置">
              <p>{{ (selected === 'platform' ? services?.model_configured : services?.knowledge_configured) ? '已配置服务地址' : '尚未配置服务地址' }}</p>
            </WorkspacePanel>
            <WorkspacePanel title="模块范围">
              <ul class="list-disc space-y-2 pl-5 marker:text-muted-foreground"><li v-for="entry in current.entries" :key="entry">{{ entry }}</li></ul>
            </WorkspacePanel>
          </template>
        </template>
        <div v-else class="space-y-4"><h1 class="text-2xl font-semibold">模块不存在</h1><Button as="a" href="#overview">返回工作台概览</Button></div>
      </div>
    </main>
  </div>
</template>

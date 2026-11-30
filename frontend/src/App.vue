<script setup lang="ts">
import {computed, onMounted, onUnmounted, ref} from 'vue'
import {readApi, type WorkspaceModule, type IntegrationStatus, type ConnectorStatus} from './api'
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
<div class="shell">
  <aside :class="{open:menuOpen}">
    <a href="#overview" class="brand"><span class="mark" aria-hidden="true"><i></i><i></i><i></i></span>智能体工作台</a>
    <label class="search"><span aria-hidden="true">⌕</span><input v-model="filter" type="search" placeholder="查找模块" aria-label="查找模块"></label>
    <nav aria-label="模块导航">
      <section v-for="group in groups" :key="group" v-show="filtered.some(m=>m.group===group)">
        <h2>{{group}}</h2>
        <a v-for="item in filtered.filter(m=>m.group===group)" :key="item.id" :href="'#'+item.id" :aria-current="item.id===selected?'page':undefined">
          {{item.title}}<span v-if="item.id===selected" aria-hidden="true">●</span>
        </a>
      </section>
      <p v-if="filter && !filtered.length">无匹配模块</p>
    </nav>
  </aside>
  <main id="content">
    <header><div><button class="menu" @click="menuOpen=!menuOpen" :aria-expanded="menuOpen">导航</button>工作空间 <b>/</b> {{current?.group || '工作台'}}</div><span class="environment"><i></i>内网工作区</span></header>
    <div class="page">
      <div v-if="loading" role="status">正在加载工作台…</div>
      <div v-else-if="error" role="alert" class="panel"><h2>无法加载工作台</h2><p>{{error}}</p><button @click="refresh">重新连接</button></div>
      <template v-else-if="current">
        <div class="heading"><h1>{{current.title}}</h1><span v-if="selected!=='overview'" class="tag">{{current.stage}}</span></div>
        <Overview v-if="selected==='overview' && services" :modules="modules" :services="services"/>
        <template v-else>
          <section v-if="selected==='connectors'" class="panel"><h2>本地化插件</h2><dl>
            <div v-for="provider in plugin?.providers" :key="provider"><dt>{{provider==='desktop'?'桌面客户端':'浏览器扩展'}}</dt><dd>{{plugin?.enabled?'已启用':'未接入'}}</dd></div>
          </dl></section>
          <section v-if="selected==='platform'||selected==='knowledge'" class="panel">
            <h2>服务配置</h2><p>{{(selected==='platform'?services?.model_configured:services?.knowledge_configured)?'已配置服务地址':'尚未配置服务地址'}}</p>
          </section>
          <section class="panel"><h2>模块范围</h2><ul class="scope"><li v-for="entry in current.entries" :key="entry">{{entry}}</li></ul></section>
        </template>
      </template>
      <section v-else class="panel"><h1>模块不存在</h1><a href="#overview">返回工作台概览</a></section>
    </div>
  </main>
</div>
</template>

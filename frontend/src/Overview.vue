<script setup lang="ts">
import { ArrowRight, Boxes, ChartColumn, History, MessageSquare, Bot, Activity, ClipboardCheck } from '@lucide/vue'
import type { IntegrationStatus } from './api'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import ModuleIcon from '@/components/ModuleIcon.vue'
import WorkspacePanel from '@/components/WorkspacePanel.vue'
defineProps<{ services: IntegrationStatus }>()
const metrics = [{name:'会话总数',icon:MessageSquare},{name:'活跃智能体',icon:Activity},{name:'智能体总数',icon:Bot},{name:'配置待审批',icon:ClipboardCheck}]
const flow = [{id:'workflow',title:'工作流',detail:'定义节点与输入参数'}, {id:'business',title:'业务中心',detail:'绑定工作流与交付目标'}, {id:'tasks',title:'任务中心',detail:'查看任务实例与执行结果'}]
const shortcuts = [{id:'agents',title:'智能体管理'}, {id:'knowledge',title:'知识库'}, {id:'collaboration',title:'任务看板'}]
</script>
<template>
  <div class="grid gap-5 xl:grid-cols-[minmax(0,2.1fr)_minmax(270px,1fr)]">
    <Card class="overflow-hidden">
      <div class="flex flex-wrap items-center justify-between gap-3 px-5 pb-2 pt-5 sm:px-6"><h2 class="text-base font-semibold">运行概况</h2>
        <span id="metric-state" class="text-xs text-muted-foreground">统计服务尚未接入</span></div>
      <section aria-label="运行指标" aria-describedby="metric-state" class="grid grid-cols-2 px-2 pb-4 pt-3 sm:grid-cols-4">
        <div v-for="(m,i) in metrics" :key="m.name" class="px-3 py-1 sm:px-4" :class="i?'sm:border-l':''"><div class="flex items-center gap-2 text-xs text-muted-foreground"><component :is="m.icon" class="h-4 w-4" />{{ m.name }}</div>
          <strong class="mt-2 block text-[30px] font-medium leading-9">—</strong></div></section>
    </Card>
    <Card class="flex flex-col justify-between overflow-hidden bg-accent/55 p-5">
      <div class="flex items-center gap-3"><span class="grid h-10 w-10 place-items-center rounded-xl border border-primary/15 bg-card text-primary"><MessageSquare class="h-5 w-5" /></span><h2 class="text-base font-semibold">对话工作区</h2></div>
      <div class="mt-4 flex items-center justify-between gap-3"><p class="text-sm text-muted-foreground">会话与调用预览</p><Button as="a" size="sm" href="#chat">进入对话<ArrowRight /></Button></div>
    </Card>
  </div>
  <div class="grid gap-5 xl:grid-cols-[minmax(0,2.1fr)_minmax(270px,1fr)]">
    <div class="min-w-0 space-y-5">
      <WorkspacePanel title="业务执行路径">
        <div class="grid gap-2 md:grid-cols-3"><a v-for="step in flow" :key="step.id" :href="'#'+step.id" class="group relative rounded-lg border bg-card p-4 hover:border-primary/40 hover:bg-accent/30">
          <div class="mb-4 flex items-center justify-between"><ModuleIcon :id="step.id" class="h-5 w-5 text-primary" /><ArrowRight class="h-4 w-4 text-muted-foreground group-hover:text-primary" /></div>
          <h3 class="font-semibold">{{ step.title }}</h3><p class="mt-1 text-xs leading-5 text-muted-foreground">{{ step.detail }}</p>
        </a></div>
      </WorkspacePanel>
      <WorkspacePanel title="最近运行记录"><template #action><Button as="a" href="#runtimes" variant="link" size="sm" class="h-auto p-0">运行时实例<ArrowRight /></Button></template>
        <div class="flex items-center justify-center gap-2 rounded-lg bg-muted py-7 text-muted-foreground"><History class="h-5 w-5" />运行记录尚未接入</div>
      </WorkspacePanel>
    </div>
    <div class="min-w-0 space-y-5">
      <WorkspacePanel title="服务接入"><dl class="divide-y"><div v-for="row in [{id:'platform',name:'模型服务',value:services.model_configured?'已配置地址':'未配置'},{id:'knowledge',name:'知识库服务',value:services.knowledge_configured?'已配置地址':'未配置'},{id:'connectors',name:'本地化插件',value:'查看接口'}]" :key="row.id" class="workspace-row">
        <dt>{{ row.name }}</dt><dd><a :href="'#'+row.id" :aria-label="row.name+'，'+row.value" class="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-primary">{{ row.value }}<ArrowRight class="h-3.5 w-3.5" /></a></dd></div></dl></WorkspacePanel>
      <WorkspacePanel title="常用模块"><div class="flex flex-wrap gap-2"><Button v-for="item in shortcuts" :key="item.id" as="a" :href="'#'+item.id" variant="outline" size="sm"><ModuleIcon :id="item.id" />{{ item.title }}</Button></div></WorkspacePanel>
    </div>
  </div>
  <div class="grid gap-5 md:grid-cols-2"><WorkspacePanel title="资源分布"><p class="flex items-center gap-3 text-muted-foreground"><Boxes class="h-5 w-5" />资源统计尚未接入</p></WorkspacePanel>
    <WorkspacePanel title="模型用量"><p class="flex items-center gap-3 text-muted-foreground"><ChartColumn class="h-5 w-5" />用量统计尚未接入</p></WorkspacePanel></div>
</template>

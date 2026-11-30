<script setup lang="ts">
import type {IntegrationStatus, WorkspaceModule} from './api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import WorkspacePanel from '@/components/WorkspacePanel.vue'
defineProps<{modules:WorkspaceModule[];services:IntegrationStatus}>()
const metrics = ['会话总数','活跃智能体','智能体总数','配置待审批']
const shortcuts = ['agents','workflow','knowledge','connectors']
</script>
<template>
  <section aria-label="运行指标" class="grid grid-cols-2 gap-3 lg:grid-cols-4">
    <Card v-for="metric in metrics" :key="metric" class="rounded-lg shadow-sm">
      <CardContent class="p-4 lg:p-5">
        <h2 class="text-sm font-medium text-muted-foreground">{{ metric }}</h2>
        <strong class="block py-1 text-3xl text-primary">—</strong>
        <small class="text-xs text-muted-foreground">未接入统计</small>
      </CardContent>
    </Card>
  </section>
  <div class="grid gap-4 lg:grid-cols-[1.25fr_1fr]">
    <WorkspacePanel title="常用模块">
      <div class="grid grid-cols-2 gap-2">
        <Button v-for="item in modules.filter(m => shortcuts.includes(m.id))" :key="item.id"
          as="a" variant="secondary" :href="'#' + item.id" class="h-11 justify-between">
          {{ item.title }}<span aria-hidden="true">↗</span>
        </Button>
      </div>
    </WorkspacePanel>
    <WorkspacePanel title="服务接入">
      <dl class="space-y-2 text-sm">
        <div class="flex items-center justify-between"><dt>模型服务</dt><dd><Badge variant="secondary">{{ services.model_configured ? '已配置地址' : '未配置' }}</Badge></dd></div>
        <div class="flex items-center justify-between"><dt>知识库服务</dt><dd><Badge variant="secondary">{{ services.knowledge_configured ? '已配置地址' : '未配置' }}</Badge></dd></div>
        <div class="flex items-center justify-between"><dt>本地化插件</dt><dd><Button as="a" variant="link" size="sm" href="#connectors" class="h-auto p-0">查看接口 →</Button></dd></div>
      </dl>
    </WorkspacePanel>
  </div>
  <div class="grid gap-4 lg:grid-cols-2">
    <WorkspacePanel title="资源分布"><p class="py-3 text-sm text-muted-foreground">资源统计尚未接入</p></WorkspacePanel>
    <WorkspacePanel title="模型用量"><p class="py-3 text-sm text-muted-foreground">用量统计尚未接入</p></WorkspacePanel>
  </div>
  <WorkspacePanel title="最近运行记录"><p class="py-3 text-sm text-muted-foreground">运行记录尚未接入</p></WorkspacePanel>
</template>

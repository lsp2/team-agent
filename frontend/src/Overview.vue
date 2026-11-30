<script setup lang="ts">
import type {IntegrationStatus, WorkspaceModule} from './api'
defineProps<{modules:WorkspaceModule[];services:IntegrationStatus}>()
const metrics = ['会话总数','活跃智能体','智能体总数','配置待审批']
const shortcuts = ['agents','workflow','knowledge','connectors']
</script>
<template>
  <section class="metrics" aria-label="运行指标">
    <article v-for="metric in metrics" :key="metric"><h2>{{metric}}</h2><strong>—</strong><small>未接入统计</small></article>
  </section>
  <div class="columns">
    <section class="panel"><h2>常用模块</h2><div class="shortcuts">
      <a v-for="item in modules.filter(m=>shortcuts.includes(m.id))" :href="'#'+item.id" :key="item.id">
        <strong>{{item.title}}</strong><span aria-hidden="true">↗</span>
      </a></div>
    </section>
    <section class="panel"><h2>服务接入</h2><dl>
      <div><dt>模型服务</dt><dd>{{services.model_configured?'已配置地址':'未配置'}}</dd></div>
      <div><dt>知识库服务</dt><dd>{{services.knowledge_configured?'已配置地址':'未配置'}}</dd></div>
      <div><dt>本地化插件</dt><dd><a href="#connectors">查看接口 →</a></dd></div>
    </dl></section>
  </div>
  <div class="columns equal"><section class="panel"><h2>资源分布</h2><p class="empty">资源统计尚未接入</p></section>
    <section class="panel"><h2>模型用量</h2><p class="empty">用量统计尚未接入</p></section></div>
  <section class="panel"><h2>最近运行记录</h2><p class="empty">运行记录尚未接入</p></section>
</template>

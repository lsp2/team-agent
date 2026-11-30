<script setup lang="ts">
import { computed, ref } from 'vue'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import ModuleTabs from '@/components/ModuleTabs.vue'
defineProps<{ configured:boolean }>()
const settings = [
  {name:'模型管理', fields:['供应商与服务地址','模型列表与 Embedding','智能体引用与最近变更']},
  {name:'长期记忆', fields:['租户级记忆服务','智能体独立开关']},
  {name:'联网搜索', fields:['搜索引擎','自托管地址与授权凭证']},
  {name:'网关与限流', fields:['网关策略与调用限额']},
  {name:'智能体上下文', fields:['可见性与默认运行时','SOUL、USER、MEMORY、AGENTS 画像']},
  {name:'密钥与凭证', fields:['凭证名称','租户或智能体作用域']},
  {name:'配置审计', fields:['配置修改与审核记录']},
]
const selected = ref('模型管理')
const active = computed(()=>settings.find(x=>x.name===selected.value)!)
</script>
<template>
  <Card class="overflow-hidden"><ModuleTabs :labels="settings.map(s=>s.name)" :selected="selected" @select="selected=$event" />
    <div class="px-5 py-4"><div class="mb-3 flex items-center justify-between gap-3"><h2 class="text-base font-semibold">{{ active.name }}</h2>
      <Badge variant="secondary">{{ selected==='模型管理'?(configured?'已配置服务地址':'未配置服务地址'):'待接入' }}</Badge></div>
      <ul class="divide-y"><li v-for="field in active.fields" :key="field" class="workspace-row">{{ field }}</li></ul>
    </div>
  </Card>
</template>

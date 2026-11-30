<script setup lang="ts">
import { Card } from '@/components/ui/card'
import EmptyView from '@/components/EmptyView.vue'
defineProps<{ board: boolean }>()
const lanes = ['待分解', '待执行', '执行中', '已完成']
</script>
<template>
  <section v-if="board" aria-label="协作看板">
    <p class="mb-4 text-sm text-muted-foreground">协作任务尚未接入</p>
    <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><div v-for="lane in lanes" :key="lane" class="min-h-36 rounded-xl border bg-muted/60 p-3 xl:min-h-60">
      <h2 class="border-b pb-3 font-semibold">{{ lane }}</h2></div></div>
  </section>
  <Card v-else class="grid overflow-hidden md:grid-cols-[minmax(110px,0.7fr)_minmax(130px,1fr)_minmax(170px,1.4fr)]">
    <section v-for="(part,i) in ['智能体','定时任务','任务详情']" :key="part" class="min-w-0 border-b md:border-b-0" :class="i?'md:border-l':''">
      <h2 class="border-b bg-muted/60 px-4 py-3 font-semibold">{{ part }}</h2>
      <EmptyView :text="['智能体列表尚未接入','选择智能体后查看任务','选择任务后查看最近运行日志'][i]" />
    </section>
  </Card>
</template>

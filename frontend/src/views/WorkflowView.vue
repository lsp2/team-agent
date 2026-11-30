<script setup lang="ts">
import { ref } from 'vue'
import { Workflow, SlidersHorizontal } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import ModuleTabs from '@/components/ModuleTabs.vue'
const inspect = ref(false)
const selected = ref('输入')
</script>
<template>
  <Card class="overflow-hidden">
    <div class="flex items-center justify-between gap-3 border-b px-5 py-3"><h2 class="font-semibold">编排画布</h2>
      <Button variant="outline" size="sm" :aria-expanded="inspect" @click="inspect=!inspect"><SlidersHorizontal />运行面板</Button></div>
    <div class="grid" :class="inspect?'lg:grid-cols-[minmax(0,1fr)_260px]':''">
      <div class="canvas-grid grid min-h-[360px] place-items-center p-5">
        <div class="rounded-xl border bg-card px-8 py-6 text-center"><Workflow class="mx-auto mb-3 h-7 w-7 text-primary" /><p class="font-medium">尚未载入工作流</p>
          <p class="mt-1 text-xs text-muted-foreground">节点编排服务尚未接入</p></div>
      </div>
      <section v-if="inspect" class="border-t lg:border-l lg:border-t-0"><ModuleTabs :labels="['输入','输出']" :selected="selected" @select="selected=$event" />
        <p class="p-5 text-sm text-muted-foreground">{{ selected==='输入'?'选定工作流后可查看输入参数。':'执行后可查看输出 JSON。' }}</p></section>
    </div>
  </Card>
</template>

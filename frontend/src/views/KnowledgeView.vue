<script setup lang="ts">
import { defineAsyncComponent, ref } from 'vue'
import { FolderTree } from '@lucide/vue'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import ModuleTabs from '@/components/ModuleTabs.vue'
import EmptyView from '@/components/EmptyView.vue'
defineProps<{ configured: boolean }>()
const FilePreview = defineAsyncComponent(() => import('@/components/FilePreview.vue'))
const labels = ['文档','文件预览','检索测试','知识图谱','授权管理','资料同步','设置']
const selected = ref('文档')
const notices: Record<string,string> = {
  '检索测试':'选择知识库后可查看库内检索，跨库检索使用全局范围。','知识图谱':'图谱数据尚未接入',
  '授权管理':'用户与智能体授权记录尚未接入','资料同步':'资料投递与同步记录尚未接入',
}
</script>
<template>
  <Card class="overflow-hidden">
    <ModuleTabs :labels="labels" :selected="selected" @select="selected=$event" />
    <div v-if="selected==='文档'" class="grid md:grid-cols-[190px_minmax(0,1fr)]">
      <aside class="border-b bg-muted/60 p-4 md:border-b-0 md:border-r"><h2 class="flex items-center gap-2 font-medium"><FolderTree class="h-4 w-4" />文件目录</h2>
        <p class="mt-3 text-xs text-muted-foreground">尚未选择知识库</p></aside>
      <section><div class="border-b px-5 py-3 text-sm font-semibold">文档列表</div><EmptyView text="选择知识库后查看文档" /></section>
    </div>
    <FilePreview v-else-if="selected==='文件预览'" />
    <dl v-else-if="selected==='设置'" class="divide-y px-5"><div class="workspace-row"><dt>知识库服务</dt><dd><Badge variant="secondary">{{ configured?'已配置地址':'未配置地址' }}</Badge></dd></div>
      <div class="workspace-row"><dt>当前知识库</dt><dd class="text-muted-foreground">未选择</dd></div></dl>
    <EmptyView v-else :text="notices[selected]" />
  </Card>
</template>

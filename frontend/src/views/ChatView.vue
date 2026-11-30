<script setup lang="ts">
import { defineAsyncComponent, ref } from 'vue'
import { MessageSquare, PanelRight, Send } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import ModuleTabs from '@/components/ModuleTabs.vue'
import EmptyView from '@/components/EmptyView.vue'
const FilePreview = defineAsyncComponent(() => import('@/components/FilePreview.vue'))
const search = ref('')
const preview = ref(false)
const active = ref('文件预览')
</script>
<template>
  <Card class="overflow-hidden">
    <div class="grid md:grid-cols-[180px_minmax(0,1fr)]">
      <section class="border-b bg-muted/50 p-4 md:border-b-0 md:border-r">
        <h2 class="mb-3 font-semibold">会话</h2><Input v-model="search" type="search" aria-label="搜索会话" placeholder="搜索会话" class="bg-card" />
        <p class="mt-4 text-xs text-muted-foreground">{{ search ? '尚无可搜索的会话' : '会话记录尚未接入' }}</p>
      </section>
      <div class="min-w-0">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b p-3"><label class="flex items-center gap-2 text-xs">智能体<select disabled class="field"><option>未配置</option></select></label>
          <Button size="sm" variant="ghost" :aria-expanded="preview" @click="preview=!preview"><PanelRight />调用预览</Button></div>
        <div class="grid" :class="preview ? 'xl:grid-cols-[minmax(0,1fr)_220px]' : ''">
          <div><div class="grid min-h-[220px] place-items-center"><EmptyView text="对话服务尚未接入"><template #icon><MessageSquare class="h-5 w-5" /></template></EmptyView></div>
            <div class="m-4 rounded-xl border bg-muted/50 p-3"><textarea disabled aria-label="消息内容" placeholder="智能体接入后可发送消息" class="w-full resize-none bg-transparent p-1" rows="2"></textarea>
              <div class="flex items-center justify-between"><label class="flex items-center gap-2 text-xs text-muted-foreground">最大执行步数<input type="number" min="1" value="8" class="field w-16" aria-label="最大执行步数" /></label>
                <Button size="sm" disabled><Send />发送</Button></div>
            </div>
          </div>
          <section v-if="preview" class="border-t xl:border-l xl:border-t-0"><ModuleTabs :labels="['文件预览','浏览器调用']" :selected="active" @select="active=$event" />
            <FilePreview v-if="active==='文件预览'" /><EmptyView v-else text="暂无浏览器调用记录" /></section>
        </div>
      </div>
    </div>
  </Card>
</template>

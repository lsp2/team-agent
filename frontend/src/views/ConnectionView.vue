<script setup lang="ts">
import { ref } from 'vue'
import { Monitor, Blocks, Network, KeyRound } from '@lucide/vue'
import type { ConnectorStatus } from '@/api'
import ModuleTabs from '@/components/ModuleTabs.vue'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
defineProps<{ plugin: ConnectorStatus }>()
const selected = ref('本地化插件')
const local = [{ id:'desktop', name:'桌面客户端',icon:Monitor,desc:'通过桌面客户端连接企业数据源。' },
 { id:'browser-extension',name:'浏览器扩展',icon:Blocks,desc:'通过浏览器扩展接入本机页面操作。' }]
const remote = [{id:'remote',name:'远程连接',icon:Network,desc:'连接部署在内网的企业服务。'},
 {id:'oauth',name:'OAuth 授权',icon:KeyRound,desc:'通过用户授权连接第三方平台。'}]
</script>
<template>
  <Card class="overflow-hidden">
    <ModuleTabs :labels="['本地化插件','远程与授权']" :selected="selected" @select="selected=$event" />
    <div class="grid gap-4 p-4 sm:grid-cols-2 sm:p-5"><article v-for="item in selected==='本地化插件'?local.filter(x=>plugin.providers.includes(x.id)):remote" :key="item.id" class="rounded-lg border p-5">
      <div class="flex items-center justify-between"><component :is="item.icon" class="h-6 w-6 text-primary" aria-hidden="true" />
        <Badge variant="secondary">{{ selected==='本地化插件'?(plugin.enabled?'已启用':'未接入'):'待接入' }}</Badge></div>
      <h2 class="mt-4 font-semibold">{{ item.name }}</h2><p class="mt-1 text-sm text-muted-foreground">{{ item.desc }}</p>
    </article></div>
  </Card>
</template>

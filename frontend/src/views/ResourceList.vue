<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import type { WorkspaceModule } from '@/api'
import { Card } from '@/components/ui/card'
import ModuleTabs from '@/components/ModuleTabs.vue'
import EmptyView from '@/components/EmptyView.vue'
import { resourceViews } from './resourceViews'
const DataGrid = defineAsyncComponent(() => import('@/components/DataGrid.vue'))
const props = defineProps<{ item: WorkspaceModule }>()
const views = computed(() => resourceViews[props.item.id] ?? [{name: props.item.title, columns: ['名称', '状态'], empty: '目录尚未接入'}])
const selected = ref('')
const active = computed(() => views.value.find(v => v.name === selected.value) || views.value[0])
</script>
<template>
  <Card class="overflow-hidden">
    <ModuleTabs v-if="views.length > 1" :labels="views.map(v=>v.name)" :selected="active.name" @select="selected=$event" />
    <h2 v-else class="px-5 py-4 text-base font-semibold">{{ active.name }}</h2>
    <DataGrid :columns="active.columns" :rows="active.rows || []" :label="active.name" />
    <EmptyView v-if="!active.rows?.length" :text="active.empty" />
  </Card>
</template>

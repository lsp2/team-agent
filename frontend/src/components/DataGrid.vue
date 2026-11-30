<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Handsontable from 'handsontable/dist/handsontable.full.min.js'
import 'handsontable/dist/handsontable.full.min.css'

const props = defineProps<{ columns: string[]; rows: string[][]; label: string }>()
const host = ref<HTMLDivElement>()
let grid: Handsontable | undefined
let observer: ResizeObserver | undefined
function settings() {
  return {
    data: props.rows.map(r => [...r]), colHeaders: [...props.columns], columns: props.columns.map((_,i)=>({data:i, type:'text'})),
    readOnly:true, rowHeaders:false, minRows:0, minSpareRows:0, rowHeights:38, columnHeaderHeight:36,
    height:props.rows.length ? Math.min(420, 52 + props.rows.length * 38) : 40,
    stretchH:'all' as const, colWidths:105, fillHandle:false, contextMenu:false,
  }
}
onMounted(() => {
  if (!host.value) return
  grid = new Handsontable(host.value, settings())
  let width = host.value.clientWidth
  observer = new ResizeObserver(() => {
    if (host.value && width !== host.value.clientWidth) { width = host.value.clientWidth; grid?.render() }
  })
  observer.observe(host.value)
})
watch(() => [props.columns, props.rows], () => grid?.updateSettings(settings(),false))
onBeforeUnmount(() => { observer?.disconnect(); grid?.destroy() })
</script>
<template><div ref="host" class="workspace-grid min-w-0 overflow-hidden" role="region" :aria-label="label" /></template>

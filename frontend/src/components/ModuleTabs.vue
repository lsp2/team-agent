<script setup lang="ts">
defineProps<{ labels: string[]; selected: string }>()
defineEmits<{ select: [value: string] }>()
</script>
<template>
  <div role="group" aria-label="切换视图" class="flex flex-wrap gap-1 border-b px-3 pt-2">
    <button v-for="label in labels" :key="label" :aria-pressed="selected === label" class="border-b-2 px-3 py-2 text-sm font-medium"
      :class="selected === label ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'"
      @click="$emit('select',label)">{{ label }}</button>
  </div>
</template>

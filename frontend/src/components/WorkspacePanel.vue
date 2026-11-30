<script setup lang="ts">
import { Card, CardContent, CardHeader } from '@/components/ui/card'
defineProps<{ title: string }>()
</script>
<template>
  <Card class="min-w-0 rounded-xl shadow-none">
    <CardHeader class="flex-row items-center justify-between gap-3 space-y-0 px-5 pb-4 pt-5">
      <h2 class="text-base font-semibold leading-6">{{ title }}</h2>
      <slot name="action" />
    </CardHeader>
    <CardContent class="px-5 pb-5"><slot /></CardContent>
  </Card>
</template>

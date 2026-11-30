<script setup lang="ts">
import { Card, CardContent, CardHeader } from '@/components/ui/card'
defineProps<{ title: string }>()
</script>

<template>
  <Card class="min-w-0 rounded-lg shadow-sm">
    <CardHeader class="px-5 pb-3 pt-4"><h2 class="text-base font-semibold">{{ title }}</h2></CardHeader>
    <CardContent class="px-5 pb-5"><div class="border-t pt-4"><slot /></div></CardContent>
  </Card>
</template>

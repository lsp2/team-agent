<script setup lang="ts">
import { Inbox } from '@lucide/vue'
defineProps<{ text: string }>()
</script>
<template>
  <div class="flex flex-col items-center justify-center gap-3 px-4 py-10 text-center text-sm text-muted-foreground">
    <span class="grid h-10 w-10 place-items-center rounded-xl bg-muted"><slot name="icon"><Inbox aria-hidden="true" class="h-5 w-5" /></slot></span>{{ text }}
  </div>
</template>

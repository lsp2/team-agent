<script setup lang="ts">
import { Activity, BookOpen, Bot, Boxes, BriefcaseBusiness, Building2, Cable,
  ClipboardCheck, Columns3, KeyRound, LayoutGrid, ListChecks, MessageSquare,
  Network, Puzzle, ScrollText, Server, ShieldCheck, SlidersHorizontal, Sparkles,
  Timer, UserRound, Users, Workflow } from '@lucide/vue'
import type { Component } from 'vue'

defineProps<{ id: string }>()
const icons: Record<string, Component> = {
  overview: LayoutGrid, agents: Bot, teams: Users, platform: SlidersHorizontal,
  chat: MessageSquare, skills: Puzzle, connectors: Cable, knowledge: BookOpen,
  collaboration: Columns3, automation: Timer, workflow: Workflow,
  business: BriefcaseBusiness, tasks: ListChecks, evolution: Sparkles,
  tenants: Building2, users: UserRound, roles: ShieldCheck, external: Network,
  approvals: ClipboardCheck, audit: ScrollText, traces: Activity,
  accounts: KeyRound, runtimes: Server,
}
</script>
<template><component :is="icons[id] || Boxes" aria-hidden="true" :stroke-width="1.7" /></template>

import type { ChatAgent } from '@/features/chat/api'

export type Schedule =
  | { kind: 'periodic'; period: 'day' | 'week' | 'month' | 'year'; time: string; weekday?: number; day?: number; month?: number }
  | { kind: 'interval'; every: number; unit: 'hour' | 'minute' | 'second'; weekdays: number[] }
  | { kind: 'once'; date: string; time: string }

export type AutomationAgent = Omit<ChatAgent, 'visibility'> & {
  visibility: ChatAgent['visibility'] | null
  available: boolean
}

export type TaskFields = { name: string; description: string; skill_ids: string[]; schedule: Schedule }
export type Task = TaskFields & {
  id: string
  agent_id: string
  timezone: string
  enabled: boolean
  running: boolean
  queued: boolean
  next_run_at: string | null
  created_at: string
  updated_at: string
}

export type Run = {
  id: string
  trigger: 'manual' | 'schedule'
  status: 'running' | 'completed' | 'failed' | 'interrupted'
  scheduled_at: string
  started_at: string
  finished_at: string | null
  file_folder_id: string | null
  output: string | null
  error: string | null
}

export type RunDeletionTarget = {
  id: string
  started_at: string
  folder_id: string | null
  folder_name: string | null
}

export type TaskOperation = 'run' | 'pause' | 'resume' | 'delete'

async function request<T>(path: string, options?: RequestInit) {
  const response = await fetch('/api/v1/automation' + path, { credentials: 'same-origin', ...options })
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { detail?: unknown } | null
    throw new Error(typeof result?.detail === 'string' ? result.detail : '自动化请求失败，请重试')
  }
  return response.json() as Promise<T>
}

function json(method: 'POST' | 'PUT', body: object): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export const automationApi = {
  agents: (signal: AbortSignal, candidates = false) => request<{ items: AutomationAgent[]; timezone: string }>(
    candidates ? '/agents?candidates=true' : '/agents', { signal },
  ),
  tasks: (agentId: string, offset: number, signal: AbortSignal) =>
    request<{ items: Task[]; next_offset: number | null }>(
      '/tasks?' + new URLSearchParams({ agent_id: agentId, offset: String(offset) }), { signal },
    ),
  detail: (id: string, signal: AbortSignal) => request<{ task: Task }>('/tasks/' + id + '?include_runs=false', { signal }),
  runs: (id: string, offset: number, limit: number, signal: AbortSignal) =>
    request<{ items: Run[]; total: number; deletable_total: number }>(
      '/tasks/' + id + '/runs?' + new URLSearchParams({ offset: String(offset), limit: String(limit) }), { signal }),
  deletionPlan: (id: string, ids: string[] | null) => request<{ items: RunDeletionTarget[] }>(
    '/tasks/' + id + '/runs/deletion-plan', json('POST', { ids })),
  deleteRuns: (id: string, items: { id: string; folder_id: string | null }[]) =>
    request<{ deleted: number; folders_deleted: number; skipped: number }>(
      '/tasks/' + id + '/runs/delete', json('POST', { items })),
  save: (agentId: string, fields: TaskFields, id?: string) => id
    ? request<Task>('/tasks/' + id, json('PUT', fields))
    : request<Task>('/tasks', json('POST', { ...fields, agent_id: agentId })),
  operate: (id: string, action: TaskOperation) => request('/tasks/' + id + '/operation', json('POST', { action })),
}

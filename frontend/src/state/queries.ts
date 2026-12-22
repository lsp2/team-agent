import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { UserIdentity } from '@/components/user-display'

export interface WorkspaceModule {
  id: string
  title: string
  group: string
  entries: string[]
  stage: string
}

export type LocalFileProcessingRecord = {
  id: string
  file_name: string
  summary: string
  status: 'running' | 'success' | 'failed'
  started_at: string
  user: UserIdentity | null
}

export interface OverviewStatus {
  metrics: Record<'sessions' | 'active_agents' | 'agents' | 'pending_approvals', number>
}

export type OverviewWorkRecord = {
  id: string; status: string; kind: 'chat' | 'automation'; at: string
  user: UserIdentity | null; agent_name: string; duration_seconds: number | null
}

export type UsageRange = 'today' | 'yesterday' | '7d' | '30d' | 'month'
export type UsageCounts = {
  requests: number
  input_tokens: number
  output_tokens: number
  total_tokens: number
  estimated_requests: number
  historical_samples: number
}
export type UsagePoint = UsageCounts & { at: string; label: string }
type OverviewUsage = { series: UsagePoint[]; totals: UsageCounts }
type UsageUser = UsageCounts & { user_id: string; username: string | null; display_name: string | null }

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/v1' + path, { signal, headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error('服务返回 ' + response.status)
  return (await response.json()) as T
}

export function useModules() {
  return useQuery({ queryKey: ['modules'], queryFn: () => getJson<WorkspaceModule[]>('/modules') })
}

export function useOverview(scope: string, enabled: boolean) {
  return useQuery({
    queryKey: ['overview', scope],
    queryFn: () => getJson<OverviewStatus>('/overview'),
    enabled,
    staleTime: 0,
  })
}

export function useOverviewUsage(scope: string, range: UsageRange) {
  return useQuery({
    queryKey: ['overview', scope, 'usage', range],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => getJson<OverviewUsage>('/overview/usage?range=' + range, signal),
  })
}

export function useOverviewWorkRecords(scope: string, range: UsageRange, offset: number, limit: number) {
  const params = new URLSearchParams({ range, offset: String(offset), limit: String(limit) })
  return useQuery({
    queryKey: ['overview', scope, 'work-records', range, offset, limit],
    placeholderData: keepPreviousData,
    staleTime: 0,
    queryFn: ({ signal }) => getJson<{ items: OverviewWorkRecord[]; total: number }>('/overview/work-records?' + params, signal),
  })
}

export function useOverviewLocalFiles(scope: string, range: UsageRange, offset: number, limit: number) {
  const params = new URLSearchParams({ range, offset: String(offset), limit: String(limit) })
  return useQuery({
    queryKey: ['overview', scope, 'local-files', range, offset, limit],
    placeholderData: keepPreviousData,
    staleTime: 0,
    queryFn: ({ signal }) => getJson<{ items: LocalFileProcessingRecord[]; total: number }>('/overview/local-files?' + params, signal),
  })
}

export function useOverviewUsers(scope: string, range: UsageRange, offset: number, limit: number) {
  const params = new URLSearchParams({ range, offset: String(offset), limit: String(limit) })
  return useQuery({
    queryKey: ['overview', scope, 'usage-users', range, offset, limit],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => getJson<{ items: UsageUser[]; total: number }>('/overview/usage/users?' + params, signal),
  })
}

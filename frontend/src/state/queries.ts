import { useQuery } from '@tanstack/react-query'

export interface WorkspaceModule {
  id: string
  title: string
  group: string
  entries: string[]
  stage: string
}

export interface OverviewStatus {
  metrics: Record<'sessions' | 'active_agents' | 'agents' | 'pending_approvals', number | null>
  resources: Record<'templates' | 'expert_teams' | 'skills' | 'knowledge_libraries' | 'automation_tasks', number | null>
  recent_runs: {
    id: string; title: string; agent_name: string; status: string; kind: 'chat' | 'automation'; at: string
  }[]
  usage: { input_tokens: number; output_tokens: number; turns: number; estimated_turns: number } | null
  services: { model_providers: number | null; knowledge: boolean; object_store: boolean }
}

export interface ConnectorStatus {
  enabled: boolean
  providers: string[]
  capabilities: string[]
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch('/api/v1' + path, { headers: { Accept: 'application/json' } })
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

export function useConnectors(enabled: boolean) {
  return useQuery({
    queryKey: ['connectors'],
    queryFn: () => getJson<ConnectorStatus>('/connectors/local'),
    enabled,
  })
}

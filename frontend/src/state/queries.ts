import { useQuery } from '@tanstack/react-query'

export interface WorkspaceModule {
  id: string
  title: string
  group: string
  entries: string[]
  stage: string
}

export interface IntegrationStatus {
  model_configured: boolean
  knowledge_configured: boolean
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

export function useIntegrationStatus() {
  return useQuery({
    queryKey: ['integrations'],
    queryFn: () => getJson<IntegrationStatus>('/integrations/status'),
  })
}

export function useConnectors() {
  return useQuery({
    queryKey: ['connectors'],
    queryFn: () => getJson<ConnectorStatus>('/connectors/local'),
  })
}

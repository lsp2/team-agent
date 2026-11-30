export interface WorkspaceModule {
  id: string
  title: string
  group: string
  entries: string[]
  stage: string
}
export interface IntegrationStatus { model_configured: boolean; knowledge_configured: boolean }
export interface ConnectorStatus { enabled: boolean; providers: string[]; capabilities: string[] }

export async function readApi<T>(path: string): Promise<T> {
  const response = await fetch('/api/v1/' + path, {headers: {Accept: 'application/json'}})
  if (!response.ok) throw new Error('服务返回 ' + response.status)
  return response.json()
}

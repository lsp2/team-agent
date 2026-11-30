export interface WorkspaceModule {
  id: string
  title: string
  group: string
  entries: string[]
  stage: string
}
export interface IntegrationStatus { model_configured: boolean; knowledge_configured: boolean }
export interface ConnectorStatus { enabled: boolean; providers: string[]; capabilities: string[] }

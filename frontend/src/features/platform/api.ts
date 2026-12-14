export async function platformRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(typeof data?.detail === 'string' ? data.detail : '操作失败，请重试')
  }
  return (response.status === 204 || response.status === 202) ? undefined as T : await response.json() as T
}

export type UserContextInput = { user: string; version: number }
export type SoulContextInput = { soul: string; version: number }
export type ContextDefaults = UserContextInput & { soul: string; soul_version: number }

export const contextDefaultsKey = (scope: string) => ['platform', scope, 'agent-context'] as const
const contextPath = '/platform/contexts/defaults'

export const loadContextDefaults = () => platformRequest<ContextDefaults>(contextPath)
export const saveUserContext = (input: UserContextInput) =>
  platformRequest<ContextDefaults>(contextPath, 'PUT', input)

export const saveSoulContext = (input: SoulContextInput) =>
  platformRequest<ContextDefaults>(contextPath + '/soul', 'PUT', input)

export type MemorySetting = { enabled: boolean; version: number }
export type MemoryAgent = MemorySetting & {
  id: string
  name: string
  description: string
  visibility: 'private' | 'team'
  editable: boolean
}

const memoryPath = '/platform/memory'
export const memoryApi = {
  service: () => platformRequest<MemorySetting>(memoryPath),
  updateService: (input: MemorySetting) => platformRequest<MemorySetting>(memoryPath, 'PUT', input),
  agents: (params: URLSearchParams) =>
    platformRequest<{ items: MemoryAgent[]; total: number }>(memoryPath + '/agents?' + params),
  updateAgent: (id: string, input: MemorySetting) =>
    platformRequest<MemoryAgent>(memoryPath + '/agents/' + encodeURIComponent(id), 'PUT', input),
}

export type AuditPolicyInput = { enabled: boolean; kinds: string[]; domains: string[]; version: number }
export type AuditPolicy = AuditPolicyInput & { available_kinds: string[]; available_domains: string[] }

const auditPolicyPath = '/platform/audit-policy'
export const auditPolicyApi = {
  read: () => platformRequest<AuditPolicy>(auditPolicyPath),
  save: (input: AuditPolicyInput) => platformRequest<AuditPolicy>(auditPolicyPath, 'PUT', input),
}

import type { QueryClient } from '@tanstack/react-query'
import { identitySessionKey } from './session'

export const rolesKey = ['governance', 'roles'] as const
export const usersKey = ['governance', 'users'] as const
export const roleOptionsKey = ['governance', 'user-role-options'] as const

const roleLabels = new Map([
  ['owner', '所有者'], ['admin', '管理员'], ['developer', '开发者'], ['viewer', '查看者'],
])

export function roleLabel(slug: string) {
  return roleLabels.get(slug) ?? slug
}

export class GovernanceError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export async function governanceRequest<T>(sessionClient: QueryClient, target: string, options?: RequestInit): Promise<T> {
  const response = await fetch(target, { ...options, cache: 'no-store', credentials: 'same-origin' })
  if (response.status === 204) return undefined as T
  if (response.ok) return await response.json() as T
  if (response.status === 401 || response.status === 403)
    void sessionClient.invalidateQueries({ queryKey: identitySessionKey })
  const result = await response.json().catch(() => null) as { detail?: unknown } | null
  throw new GovernanceError(response.status, typeof result?.detail === 'string' ? result.detail : '请求失败，请重试')
}

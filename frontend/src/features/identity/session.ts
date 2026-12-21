import { useQuery } from '@tanstack/react-query'

export interface IdentitySession {
  username: string
  tenant_id: string
  user_id: string
  display_name: string
  role: string
  permissions: string[]
}

export interface LoginCredentials {
  department_code: string
  username: string
  password: string
}

const AUTH_PATH = '/api/v1/auth'
export const identitySessionKey = ['identity', 'session'] as const

export function hasPermission(session: IdentitySession, permission: string) {
  return session.permissions.includes('*') || session.permissions.includes(permission)
}

async function readSession(signal: AbortSignal): Promise<IdentitySession | null> {
  const response = await fetch(AUTH_PATH + '/me', {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  if (response.status === 401) return null
  if (!response.ok) throw new Error('无法检查登录状态')
  return (await response.json()) as IdentitySession
}

export function useIdentitySession() {
  return useQuery({
    queryKey: identitySessionKey,
    queryFn: async (context) => {
      await Promise.resolve()
      return readSession(context.signal)
    },
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  })
}

export async function signIn(credentials: LoginCredentials): Promise<IdentitySession> {
  const response = await fetch(AUTH_PATH + '/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
  })
  if (response.status === 401) throw new Error('请检查部门编号、用户名和密码')
  if (!response.ok) throw new Error('登录失败，请稍后重试')
  return (await response.json()) as IdentitySession
}

export async function signOut(): Promise<void> {
  const response = await fetch(AUTH_PATH + '/logout', { method: 'POST', credentials: 'same-origin' })
  if (!response.ok && response.status !== 401) throw new Error('退出失败，请重试')
}

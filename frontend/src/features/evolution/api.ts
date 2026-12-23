import { request } from '@/features/knowledge/api'

export type Content = {
  title: string
  trigger: string
  guidance: string
  exceptions: string
  verification: string
  evidence: string
}
export type Source = { kind: string; name: string; note?: string; reason?: string; id?: string; library_id?: string }
export type Experience = {
  id: string
  agent_id: string
  agent_name?: string
  direction_id: string | null
  business: string
  scope: 'private' | 'team' | 'group'
  status: 'published' | 'pending' | 'rejected' | 'returned'
  content: Content
  source: Source
  decision: string | null
  enabled: boolean
  editable: boolean
  pending_revision: boolean
  version: number
  latest_version: number
  updated_at: string
}
export type Direction = {
  id: string
  name: string
  business: string
  description: string
  method: 'criteria' | 'procedure' | 'example' | 'quality'
}
export type Settings = { provider_id: string | null; model: string | null; strategy: 'compact' | 'standard' | 'full' }
export type Provider = { id: string; name: string; models: { name: string; display_name: string }[] }
export type Job = {
  id: string
  source: string
  agent_id: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  error: string | null
  candidate_count: number
  created_at: string
}
export type Usage = {
  id: string
  experience_id: string
  title: string
  scope: 'private' | 'team' | 'group'
  agent_name: string
  version: number
  kind: 'chat' | 'automation' | 'group'
  context_id: string
  run_id: string
  input_summary: string
  injected: string
  budget_units: number
  created_at: string
}
export type Version = { version: number; content: Content; source: Source; created_at: string; active: boolean }
export type Page<T> = { items: T[]; next_offset: number | null }
export const key = ['evolution']
export const emptyContent: Content = { title: '', trigger: '', guidance: '', exceptions: '', verification: '', evidence: '' }
export const methods = { criteria: '判断标准', procedure: '做事方法', example: '优秀示例', quality: '质量要求' }

export function get<T>(path: string, signal?: AbortSignal) {
  return request<T>('/evolution' + path, { signal })
}

export function write(path: string, body: unknown, method = 'POST') {
  return request<{ id?: string }>('/evolution' + path, { method, body: JSON.stringify(body) })
}

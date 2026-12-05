export type Visibility = 'private' | 'shared' | 'tenant'
export type GrantPermission = 'read' | 'write' | 'manage'
export type Library = {
  creator_username?: string | null
  id: string
  name: string
  description: string
  visibility: Visibility
  access: GrantPermission
  can_edit: boolean
  can_delete: boolean
  delete_mode: 'direct' | 'approval' | null
  can_unshare: boolean
  pending_action: 'delete' | 'unshare' | null
  withdraw_approval_id: string | null
  status: string
  created_at: string
  updated_at: string
}
export type Folder = { id: string; name: string; parent_id: string | null }
export type LibraryDocument = {
  id: string
  name: string
  size: number
  content_type: string
  folder_id: string | null
  index_status?: string
  created_at: string
}
export type GrantSubjectType = 'user' | 'agent'
export type GrantSubject = { id: string; name: string; detail: string }
export type Grant = {
  subject_type: GrantSubjectType
  subject_id: string
  subject_name?: string | null
  permission: GrantPermission
  expires_at: string | null
}
export type SearchHit = { document_id: string; document_name?: string; document_size?: number; library_id?: string; library_name?: string; passage_number?: number; text: string; score: number }
export type SearchResult = { items: SearchHit[]; partial?: boolean }
export type KnowledgeGraph = {
  configured: boolean
  nodes: { id: string; name: string; type: 'folder' | 'document' }[]
  edges: { from: string; to: string; relation: string }[]
}
export type Delivery = {
  id: string
  document_id: string
  destination: string
  status: 'waiting' | 'sending' | 'failed' | 'sent' | 'blocked'
  attempts: number
  last_error: string | null
}
export type ServiceStatus = {
  graph_configured: boolean
  sync_configured: boolean
  destination_configured: boolean
}

const root = '/api/v1'
const enc = encodeURIComponent

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(root + path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    if (response.status >= 500) throw new Error('服务暂时不可用，请重试。')
    const body = await response.json().catch(() => null) as { detail?: string } | null
    throw new Error(body?.detail || '请求未完成，请检查输入后重试。')
  }
  return (response.status === 204 || response.status === 202) ? undefined as T : await response.json() as T
}

export function getLibraries(filters: { visibility: string; q: string; permission?: string; offset?: number; writable?: boolean }, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: '100', offset: String(filters.offset ?? 0) })
  if (filters.writable) params.set('writable', 'true')
  if (filters.visibility !== 'all') params.set('visibility', filters.visibility)
  if (filters.permission && filters.permission !== 'all') params.set('permission', filters.permission)
  if (filters.q.trim()) params.set('q', filters.q.trim())
  return request<{ items: Library[]; total: number; offset: number; limit: number }>(`/libraries?${params}`, { signal })
}

export async function getWritableLibraries(signal: AbortSignal) {
  const items: Library[] = []
  let offset = 0
  do {
    const page = await getLibraries({ visibility: 'all', q: '', writable: true, offset }, signal)
    items.push(...page.items)
    offset += page.limit
    if (offset >= page.total) return items
  } while (!signal.aborted)
  return items
}

export function importPersonalFile(libraryId: string, entryId: string, folderId: string | null) {
  return request<Pick<LibraryDocument, 'id' | 'name' | 'size' | 'folder_id'>>(libraryPath(libraryId) + '/documents/from-personal-file', {
    method: 'POST', body: JSON.stringify({ entry_id: entryId, folder_id: folderId }),
  })
}

export function createLibrary(input: { name: string; description: string; visibility: Visibility }) {
  return request<Library>('/libraries', { method: 'POST', body: JSON.stringify(input) })
}

export function searchLibraries(q: string, scope?: { libraryId?: string; folderId?: string; documentId?: string }, signal?: AbortSignal) {
  const params = new URLSearchParams({ q, limit: '30' })
  if (scope?.libraryId) params.set('library_id', scope.libraryId)
  if (scope?.folderId) params.set('folder_id', scope.folderId)
  if (scope?.documentId) params.set('document_id', scope.documentId)
  return request<SearchResult>(`/libraries/search?${params}`, { signal })
}

export function libraryPath(id: string) { return `/libraries/${enc(id)}` }

export const libraryPermissionLabels = { read: '读', write: '读写', manage: '管理' }

export function searchGrantSubjects(libraryId: string, subjectType: GrantSubjectType, q: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ subject_type: subjectType, q })
  return request<{ items: GrantSubject[] }>(libraryPath(libraryId) + '/grants/subjects?' + params, { signal })
}

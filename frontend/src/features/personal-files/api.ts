export type Entry = {
  id: string
  parent_id: string | null
  name: string
  kind: 'folder' | 'file'
  content_type: string | null
  size: number | null
  created_at: string
  updated_at: string
}

export type FileMention = Pick<Entry, 'id' | 'name' | 'content_type'> & { location: string }

export type Listing = { items: Entry[]; next_offset: number | null }
export type Directory = Listing & { folder: Entry | null }
export type Sort = 'name' | 'time'
const base = '/api/v1/personal-files'

async function request<T>(path: string, options?: RequestInit) {
  const response = await fetch(base + path, { credentials: 'same-origin', ...options })
  if (!response.ok) {
    const error = await response.json().catch(() => null) as { detail?: unknown } | null
    throw new Error(typeof error?.detail === 'string' ? error.detail : '个人网盘请求失败，请重试')
  }
  return response.json() as Promise<T>
}

function json(method: 'POST' | 'PATCH', body: object): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export const personalFiles = {
  mentions: (q: string, signal: AbortSignal) =>
    request<{ items: FileMention[] }>('/mentions?' + new URLSearchParams({ q }), { signal }),
  tree: (signal: AbortSignal) => request<{ items: Entry[] }>('/tree', { signal }),
  list: (parent: string | null, q: string, sort: Sort, reverse: boolean, offset: number, signal?: AbortSignal, limit = 200) => {
    const search = new URLSearchParams({ q, sort, reverse: String(reverse), offset: String(offset), limit: String(limit) })
    if (parent) search.set('parent_id', parent)
    return request<Listing>('/entries?' + search, { signal })
  },
  conversation: (id: string, offset: number, signal?: AbortSignal, limit = 200) =>
    request<Directory>('/conversations/' + id + '?offset=' + offset + '&limit=' + limit, { signal }),
  folder: (name: string, parent_id: string | null) => request<Entry>('/folders', json('POST', { name, parent_id })),
  upload: (upload_id: string, parent_id: string | null, signal: AbortSignal) =>
    request<Entry>('/uploads', { ...json('POST', { upload_id, parent_id }), signal }),
  rename: (id: string, name: string) => request<Entry>('/entries/' + id, json('PATCH', { name })),
  move: (ids: string[], parent_id: string | null) => request<{ count: number }>('/move', json('POST', { ids, parent_id })),
  delete: (ids: string[]) => request<{ count: number }>('/delete', json('POST', { ids })),
  download: (id: string) => base + '/entries/' + id + '/download',
  archive: (ids: string[]) => base + '/archive?' + ids.map((id) => 'ids=' + encodeURIComponent(id)).join('&'),
}

export function folderPath(id?: string | null) {
  return '/personal-files' + (id ? '/' + id : '')
}

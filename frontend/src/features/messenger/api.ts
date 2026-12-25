export type ResourceKind = 'agent' | 'skill' | 'file'
export type SharedResource = {
  kind: ResourceKind
  name: string
  description?: string | null
  size?: number | null
  content_type?: string | null
  saved: boolean
}
export type GroupQuestion = {
  task_id: string
  message_id: number
  agent_id: string
  agent_name: string
  timed_out: boolean
}
export type ChatMessage = {
  question?: GroupQuestion | null
  id: number
  sender_id: string
  sender_name: string
  sender_is_agent?: boolean
  text: string
  created_at: string
  share: SharedResource | null
}
export type Conversation = {
  id: string
  kind: 'group' | 'direct'
  name: string
  manager_id?: string
  joined_at?: string
  peer_id?: string
  active?: boolean
  unread: number
  last: ChatMessage | null
  last_id: number
}
export type ConversationList = { items: Conversation[]; unread: number }
export type Member = {
  id: string
  username: string
  display_name: string
  department_name: string
  owner?: boolean
  temporary?: boolean
}
export type ResourceOption = { id: string; name: string; description?: string; size?: number; content_type?: string; knowledge_count?: number }
export type ShareSelection = { kind: ResourceKind; resource_id: string; confirm_knowledge?: boolean }
export type Folder = { id: string; parent_id: string | null; name: string }
export type MessagePage = { items: ChatMessage[]; before: number | null }

async function request<T>(path: string, init?: RequestInit, root = '/api/v1/messenger'): Promise<T> {
  const response = await fetch(root + path, {
    credentials: 'same-origin', ...init,
    headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(typeof body?.detail === 'string' ? body.detail : '消息请求失败（' + response.status + '）')
  }
  return response.status === 204 ? undefined as T : await response.json() as T
}

const post = (data: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(data) })
const conversationPath = (id: string) => '/conversations/' + encodeURIComponent(id)

export const messengerApi = {
  groupedAgents: (signal?: AbortSignal) => request<{ groups: {id: string; name: string; items: {id: string; name: string}[]}[] }>('/groups/agents', {signal}),
  conversations: (signal?: AbortSignal) => request<ConversationList>('/conversations', { signal, cache: 'no-store' }),
  users: (query: string, signal?: AbortSignal) => request<{ items: Member[] }>('/users?' + new URLSearchParams({ q: query }), { signal }),
  direct: (user_id: string) => request<{ id: string }>('/direct', post({ user_id })),
  members: (id: string, signal?: AbortSignal) => request<{ items: Member[]; can_manage: boolean }>(conversationPath(id) + '/members', { signal }),
  addMember: (id: string, user_id: string) => request<void>(conversationPath(id) + '/members', post({ user_id })),
  removeMember: (id: string, userId: string) => request<void>(conversationPath(id) + '/members/' + encodeURIComponent(userId), { method: 'DELETE' }),
  messages: (id: string, before?: number, signal?: AbortSignal) =>
    request<MessagePage>(conversationPath(id) + '/messages?' + new URLSearchParams({ limit: '20', ...(before ? { before: String(before) } : {}) }), { signal, cache: 'no-store' }),
  endQuestion: (id: string, question: GroupQuestion) =>
    request<void>('/groups/' + encodeURIComponent(id.slice(6)) + '/tasks/' + question.task_id + '/stop?question_id=' + question.message_id, { method: 'POST' }),
  send: (id: string, data: { reply_task_id?: string; reply_to?: number; client_id: string; text: string; share?: ShareSelection; agent_ids?: string[]; browser_client_id?: string; data_client_id?: string; local_file_client_id?: string; custom_client_id?: string; private_data_catalog?: import('@/features/data-extension/api').PrivateDataCatalog }) =>
    request<ChatMessage>(conversationPath(id) + '/messages', post(data)),
  read: (id: string, message_id: number) => request<void>(conversationPath(id) + '/read', post({ message_id })),
  shareOptions: (kind: ResourceKind, query: string, signal?: AbortSignal) =>
    request<{ items: ResourceOption[] }>('/share-options?' + new URLSearchParams({ kind, q: query }), { signal }),
  folders: (signal?: AbortSignal) => request<{ items: Folder[] }>('/tree', { signal }, '/api/v1/personal-files'),
  fileUrl: (id: number) => "/api/v1/messenger/messages/" + id + "/file",
  save: (id: number, data: { folder_id?: string | null; new_folder?: string | null; request_id?: string } = {}) =>
    request<{ id: string; already_saved?: boolean; skipped_knowledge_bases?: number }>('/messages/' + id + '/save', post(data)),
}

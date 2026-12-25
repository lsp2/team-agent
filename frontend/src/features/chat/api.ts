import type { PrivateDataCatalog } from '@/features/data-extension/api'
export type ChatAgent = { id: string; name: string; description: string; visibility: 'private' | 'team' }
export type Skill = { id: string; name: string }
type BoundSkill = Skill & {
  description: string
  source: 'personal' | 'team' | null
  is_builtin: boolean
  creator_username: string | null
  created_at: string | null
}
export type ChatModel = { name: string; display_name: string; context_window?: number | null }
export type ChatLibrary = { id: string; name: string }
type ExecutionLevel = { initial_rounds: number | null; max_rounds: number | null }
export type Options = {
  default_model: string | null
  data_connector_enabled?: boolean
  models: ChatModel[]
  skills: BoundSkill[]
  libraries: ChatLibrary[]
  execution_levels?: Record<RunDifficulty, ExecutionLevel>
}
export type ChatSession = {
  id: string
  agent_id: string
  agent_name: string
  title: string
  updated_at: string
  running: boolean
  unread_turn_id: string | null
  pinned: boolean
  workspace_folder_id?: string | null
  branch_from_id?: string | null
}
export type SessionChanges = { title: string } | { pinned: boolean } | { workspace_folder_id: string | null }
export type ChatFile = { id: string; name: string; size: number; content_type: string; origin?: 'generated' }
export type RunStep = {
  id: string
  kind: 'reasoning' | 'tool'
  status: 'pending' | 'running' | 'completed' | 'failed' | 'interrupted'
  title: string
  name?: string
  batch?: number
  input?: unknown
  output?: Record<string, unknown>
  answer_offset?: number
  started_ms?: number
  ended_ms?: number
  detail?: string | null
  detail_kind?: 'summary' | 'reasoning' | null
  duration_ms?: number
  truncated?: boolean
}
export type QuestionAnswer = { choices: number[]; text?: string }
export type QuestionnaireAnswers = Record<string, QuestionAnswer>
export type ChatQuestion = {
  id: string
  batch_id?: string
  prompt: string
  options: string[]
  selected: number | null
  multiple?: boolean
  allow_text?: boolean
  answer?: QuestionAnswer
  answer_offset?: number
  sent_ms?: number
  expires_at: string
}
export type ChatContextUsage = {
  input_tokens: number
  output_tokens: number
  total_tokens: number
  cached_tokens?: number
  reasoning_tokens?: number
  max_tokens: number | null
  source: 'provider' | 'estimated'
}
export type FeedbackRating = 'good' | 'bad'
export type Feedback = { rating: FeedbackRating; job_id: string | null }
export type TurnSupplement = { id: string; text: string; answer_offset?: number; sent_ms?: number }
export type Turn = {
  id: string
  root_id?: string
  inherited?: boolean
  queued?: boolean
  text: string
  answer: string
  status: 'running' | 'completed' | 'interrupted' | 'failed'
  failure_message?: string | null
  stopped_by_user?: boolean
  supplements?: TurnSupplement[]
  accepts_supplements?: boolean
  model: string
  created_at: string
  files: ChatFile[]
  skills: Skill[]
  libraries?: ChatLibrary[]
  trace: RunStep[]
  context_usage?: ChatContextUsage | null
  feedback?: Feedback | null
  questions: ChatQuestion[]
}
export type History = ChatSession & { turns: Turn[]; before: string | null }
export type RunDifficulty = 'quick' | 'medium' | 'complex' | 'unlimited'
export type SendInput = {
  request_id: string
  text: string
  model: string | null
  difficulty: RunDifficulty
  browser_client_id?: string
  data_client_id?: string
  custom_client_id?: string
  local_file_client_id?: string
  private_data_catalog?: PrivateDataCatalog
  skill_ids: string[]
  upload_ids: string[]
  library_ids: string[]
  file_references: { turn_id: string; file_id: string }[]
  personal_file_ids: string[]
}
export type RetryInput = { request_id: string; retry_turn_id: string; continue_reply?: boolean; browser_client_id?: string; data_client_id?: string; custom_client_id?: string; local_file_client_id?: string; private_data_catalog?: PrivateDataCatalog }
type TurnEvent =
  | { type: 'start'; turn: Turn }
  | { type: 'snapshot'; turn: Turn }
  | { type: 'delta'; text: string }
  | { type: 'trace'; step: RunStep }
  | { type: 'context'; context: ChatContextUsage }
  | { type: 'question'; question: ChatQuestion }
  | { type: 'questions'; questions: ChatQuestion[] }
  | { type: 'file'; file: ChatFile }
  | { type: 'done' }
  | { type: 'stopped'; stopped_by_user?: boolean }
  | { type: 'error'; message: string }

const base = '/api/v1/conversations'
const jsonHeaders = { 'Content-Type': 'application/json' }

export class ChatRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

async function request(path: string, options?: RequestInit) {
  const response = await fetch(base + path, { credentials: 'same-origin', ...options })
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { detail?: unknown } | null
    throw new ChatRequestError(response.status, typeof payload?.detail === 'string' ? payload.detail : '对话请求失败，请重试')
  }
  return response
}

async function json<T>(path: string, options?: RequestInit) {
  return await (await request(path, options)).json() as T
}

export const chatApi = {
  agents: (signal: AbortSignal) => json<{ items: ChatAgent[] }>('/agents', { signal }),
  options: (agent: string, signal: AbortSignal, includeSystemSkills = true) => json<Options>(
    '/agents/' + encodeURIComponent(agent) + (includeSystemSkills ? '' : '?include_system_skills=false'), { signal },
  ),
  sessions: (search: string, offset: number, signal: AbortSignal) =>
    json<{ items: ChatSession[]; next_offset: number | null }>('?' + new URLSearchParams({ search, offset: String(offset) }), { signal }),
  create: (agent_id: string, signal: AbortSignal, workspace_folder_id?: string | null) => json<ChatSession>('', {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ agent_id, workspace_folder_id }), signal,
  }),
  branch: (sessionId: string, turnId: string, request_id: string) => json<ChatSession>(
    '/' + sessionId + '/turns/' + turnId + '/branch',
    { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ request_id }) },
  ),
  update: (id: string, changes: SessionChanges) => json<ChatSession>('/' + id, {
    method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(changes),
  }),
  async delete(id: string) {
    await request('/' + id, { method: 'DELETE' })
  },
  history: (id: string, signal: AbortSignal, before?: string) =>
    json<History>('/' + id + '?' + new URLSearchParams({ limit: '5', ...(before ? { before } : {}) }), { signal }),
  async markRead(id: string, turn_id: string, signal: AbortSignal) {
    await request('/' + id + '/read', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ turn_id }), signal })
  },
  turnState: (sessionId: string, turnId: string, signal: AbortSignal) =>
    json<Turn>('/' + sessionId + '/turns/' + turnId + '/state', { signal }),
  feedback: (sessionId: string, turnId: string, rating: FeedbackRating, reason: string) =>
    json<Feedback>('/' + sessionId + '/turns/' + turnId + '/feedback', {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ rating, reason }),
    }),
  async stopConversation(id: string, turnId?: string) {
    await request('/' + id + (turnId ? '/turns/' + turnId : '') + '/stop', { method: 'POST' })
  },
  supplement: (sessionId: string, turnId: string, request_id: string, text: string, answer_offset: number) =>
    json<TurnSupplement>('/' + sessionId + '/turns/' + turnId + '/supplements', {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ request_id, text, answer_offset }),
    }),
  async answerQuestionnaire(sessionId: string, turnId: string, batchId: string, answers: QuestionnaireAnswers) {
    await request('/' + sessionId + '/turns/' + turnId + '/questionnaires/' + batchId + '/answer', {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ answers }),
    })
  },
  fileUrl: (sessionId: string, turnId: string, fileId: string) =>
    base + '/' + sessionId + '/turns/' + turnId + '/files/' + fileId,
  async stream(id: string, input: SendInput | RetryInput, signal: AbortSignal, onEvent: (event: TurnEvent) => void) {
    const path = '/' + id + '/turns'
    const retry = 'retry_turn_id' in input ? input : undefined
    const payload = retry ? { request_id: retry.request_id, browser_client_id: retry.browser_client_id, data_client_id: retry.data_client_id, custom_client_id: retry.custom_client_id, local_file_client_id: retry.local_file_client_id, private_data_catalog: retry.private_data_catalog, continue_reply: retry.continue_reply } : input
    const response = await request(retry ? path + '/' + encodeURIComponent(retry.retry_turn_id) + '/retry' : path, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify(payload), signal,
    })
    const reader = response.body?.getReader()
    if (!reader) throw new Error('无法读取模型回复')
    const decoder = new TextDecoder()
    let buffer = ''
    let finished = false
    function readLines(chunk: string) {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line) as TurnEvent
        if (event.type === 'done' || event.type === 'stopped' || event.type === 'error') finished = true
        onEvent(event)
      }
    }
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        readLines(decoder.decode(value, { stream: true }))
      }
      readLines(decoder.decode())
      if (!finished) throw new Error('回复连接提前结束，请重试')
    } finally {
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
  },
}

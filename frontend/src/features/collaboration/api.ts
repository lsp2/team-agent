import type { RunStep } from '@/features/chat/api'
import type { UserIdentity } from '@/components/user-display'
import type { AgentMemberCandidate } from '@/features/agents/member-picker'
import { platformRequest } from '@/features/platform/api'

export type Definition = {
  name: string
  max_parallel: number
  agent_ids: string[]
  team_id: string | null
  coordinator_id: string
  executor_id: string
  background: string
  goal: string
  constraints: string
  acceptance: string
  auto_advance: boolean
  auto_dispatch: boolean
}

export type BoardStep = {
  title: string
  instruction: string
  agent_id: string
  parent: number | null
  state: 'pending' | 'queued' | 'running' | 'paused' | 'completed' | 'failed'
  tools?: (Partial<RunStep> & Pick<RunStep, 'status'>)[]
  blocked?: boolean
  status_label?: string
  output?: string | null
  error?: string | null
}

export type Board = {
  id: string
  definition: Definition & { member_names: Record<string, string>; team_name: string | null }
  state: 'draft' | 'queued' | 'running' | 'waiting' | 'paused' | 'completed' | 'failed'
  phase: 'triage' | 'execute' | 'execute_roots' | 'execute_children' | 'single' | null
  candidate_names?: Record<string, string>
  version: number
  busy: boolean
  steps: BoardStep[]
  error: string | null
  created_at: string
  creator: UserIdentity
  creator_username: string
  started_at: string | null
}

export type BoardLane = 'triage' | 'queued' | 'running' | 'completed'

export type Options = {
  agents: AgentMemberCandidate[]
  teams: { id: string; name: string; members: string[] }[]
  max_parallel: number
}

export type Action = 'triage' | 'advance' | 'pause' | 'resume'
export type StepAction = { action: 'run' | 'pause' | 'resume' } |
  { action: 'assign'; agent_id: string; instruction: string }
const root = '/collaboration'

export const collaborationApi = {
  list: (offset: number, search: string, lanes: BoardLane[]) => {
    const params = new URLSearchParams({ offset: String(offset) })
    if (search) params.set('q', search)
    for (const lane of lanes) params.append('lanes', lane)
    return platformRequest<{ items: (Board & { lane: BoardLane })[]; next_offset: number | null; has_active: boolean }>(root + '?' + params)
  },
  detail: (id: string) => platformRequest<Board>(root + '/' + encodeURIComponent(id)),
  options: () => platformRequest<Options>(root + '/options'),
  create: (data: Definition) => platformRequest<Board>(root, 'POST', data),
  restart: (data: Definition, board: Board) =>
    platformRequest<Board>(root + '/' + board.id + '/restart', 'POST', { ...data, version: board.version }),
  act: (board: Board, action: Action) =>
    platformRequest<Board>(root + '/' + board.id + '/actions', 'POST', { action, version: board.version }),
  actOnStep: (board: Board, index: number, action: StepAction) =>
    platformRequest<Board>(root + '/' + board.id + '/steps/' + index + '/actions', 'POST', { ...action, version: board.version }),
  remove: (board: Board) => platformRequest<void>(root + '/' + board.id + '?version=' + board.version, 'DELETE'),
}

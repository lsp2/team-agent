import { isTemplate, type Visibility } from './api'

export const agentListGroups = { agents: '智能体', private_template: '个人模板', template: '团队模板' } as const
export type AgentListGroup = keyof typeof agentListGroups

export function agentListGroup(visibility: Visibility): AgentListGroup {
  return isTemplate(visibility) ? (visibility === 'template' ? 'template' : 'private_template') : 'agents'
}

export const visibilityOptions = { private: '个人', team: '团队' }

export function visibilityGroup(visibility: Visibility): keyof typeof visibilityOptions {
  return visibility === 'team' || visibility === 'template' ? 'team' : 'private'
}

export const publicationFilterOptions = {
  published: '已发布', pending: '待审核', rejected: '未通过',
  pending_delete: '待审核删除',
}

export function publicationFilterValue(status: string | null, action: string | null) {
  if (action === 'delete') return 'pending_delete'
  return status
}

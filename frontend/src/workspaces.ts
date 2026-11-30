import type { WorkspaceModule } from './api'

export const spaces = [
  { title: '工作台', ids: ['overview'] },
  { title: '智能体', ids: ['agents', 'teams', 'chat'] },
  { title: '能力中心', ids: ['skills', 'connectors', 'knowledge'] },
  { title: '任务运营', ids: ['collaboration', 'automation', 'workflow', 'business', 'tasks', 'evolution'] },
  { title: '平台治理', ids: ['platform', 'tenants', 'users', 'roles', 'external', 'approvals', 'audit', 'traces', 'accounts', 'runtimes'] },
]
export function spaceOf(id: string) { return spaces.find(s => s.ids.includes(id)) }
export function members(ids: string[], modules: WorkspaceModule[]) {
  return ids.flatMap(id => modules.filter(m => m.id === id))
}

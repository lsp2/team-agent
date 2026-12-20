import type { Visibility } from './api'

export const visibilityOptions = { private: '个人', team: '团队' }

export function visibilityGroup(visibility: Visibility): keyof typeof visibilityOptions {
  return visibility === 'team' || visibility === 'template' ? 'team' : 'private'
}

export const publicationFilterOptions = {
  published: '已发布', pending: '待审核', rejected: '未通过',
  pending_delete: '待审核删除',
}

export const agentPublicationFilterOptions = { draft: '草稿', ...publicationFilterOptions }

export function publicationFilterValue(status: string | null, action: string | null) {
  if (action === 'delete') return 'pending_delete'
  return status
}

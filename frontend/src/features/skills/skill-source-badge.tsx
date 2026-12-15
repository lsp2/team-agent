import { ScopeBadge } from '@/components/scope-badge'
import { Badge } from '@/components/ui/badge'
import type { SkillSummary } from './api'

export const systemSkillCreator = '系统内置'

export function SkillSourceBadge({ isBuiltin, source }: { isBuiltin?: boolean; source?: SkillSummary['source'] }) {
  if (isBuiltin) return <Badge variant='outline'>内置</Badge>
  return source ? <ScopeBadge scope={source === 'team' ? 'team' : 'private'} /> : null
}

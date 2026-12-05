import { Badge } from '@/components/ui/badge'

export function ScopeBadge({ scope }: { scope: 'private' | 'team' }) {
  return <Badge>{scope === 'team' ? '团队' : '个人'}</Badge>
}

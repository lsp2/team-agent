import { Badge } from '@/components/ui/badge'

export function ScopeBadge({ scope }: { scope: 'private' | 'team' }) {
  return scope === 'team'
    ? <Badge variant='default'>团队</Badge>
    : <Badge variant='secondary'>个人</Badge>
}

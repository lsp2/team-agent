import { Badge } from '@/components/ui/badge'

export function ScopeBadge({ scope }: { scope: 'private' | 'team' }) {
  const team = scope === 'team'
  return <Badge variant='default' className={team ? 'bg-sky-700 text-white' : 'bg-violet-600 text-white'}>
    {team ? '团队' : '个人'}
  </Badge>
}

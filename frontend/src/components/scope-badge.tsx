import { Badge } from '@/components/ui/badge'

export function ScopeBadge({ scope }: { scope: 'private' | 'team' }) {
  const team = scope === 'team'
  return <Badge variant='default' className={team ? 'bg-[#3e658e] text-white' : 'bg-slate-600 text-white'}>
    {team ? '团队' : '个人'}
  </Badge>
}

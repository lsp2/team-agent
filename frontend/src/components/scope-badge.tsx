import { Badge } from '@/components/ui/badge'

export function ScopeBadge({ scope }: { scope: 'private' | 'team' | 'group' }) {
  if (scope === 'group') return <Badge variant='outline'>群聊</Badge>
  return scope === 'team'
    ? <Badge className='bg-black text-white'>平台</Badge>
    : <Badge variant='secondary'>个人</Badge>
}

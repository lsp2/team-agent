import { UsernameAvatar } from '@/components/username-avatar'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { roleLabel } from '@/features/identity/governance'

export type UserIdentity = {
  username: string
  display_name: string
  role: string | null
}

export function UserDisplay({ user, fallbackUsername, roleTitle = '角色' }: {
  user?: UserIdentity | null
  fallbackUsername?: string | null
  roleTitle?: string
}) {
  const username = user?.username || fallbackUsername
  const displayName = user?.display_name?.trim() || username

  if (!displayName) return <span className='text-sm text-muted-foreground'>未记录</span>

  return <HoverCard openDelay={200} closeDelay={100}>
    <HoverCardTrigger asChild>
      <button type='button' className='flex min-w-0 items-center gap-2 text-start'>
        <UsernameAvatar username={displayName} />
        <span className='max-w-36 break-words font-medium'>{displayName}</span>
      </button>
    </HoverCardTrigger>
    <HoverCardContent align='start'>
      <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5'>
        <dt className='text-muted-foreground'>显示名</dt><dd className='break-words'>{displayName}</dd>
        {username && <><dt className='text-muted-foreground'>邮箱或用户名</dt><dd className='break-all'>{username}</dd></>}
        {user?.role && <><dt className='text-muted-foreground'>{roleTitle}</dt><dd className='break-words'>{roleLabel(user.role)}</dd></>}
      </dl>
    </HoverCardContent>
  </HoverCard>
}

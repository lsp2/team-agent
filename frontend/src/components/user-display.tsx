import { AtSign, ShieldCheck, UserRound } from 'lucide-react'

import { UsernameAvatar } from '@/components/username-avatar'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { roleLabel } from '@/features/identity/governance'

export type UserIdentity = {
  username: string
  display_name: string
  role: string | null
  department_name?: string | null
}

export function UserDisplay({ user, fallbackUsername, roleTitle = '角色', showHoverCard = true }: {
  user?: UserIdentity | null
  fallbackUsername?: string | null
  roleTitle?: string
  showHoverCard?: boolean
}) {
  const username = user?.username || fallbackUsername
  const displayName = user?.display_name?.trim() || username

  if (!displayName) return <span className='text-sm text-muted-foreground'>未记录</span>

  if (!showHoverCard) return <span className='flex min-w-0 items-center gap-2 text-start'>
    <UsernameAvatar username={displayName} />
    <span className='max-w-36 truncate font-medium'>{displayName}</span>
  </span>

  return <HoverCard openDelay={200} closeDelay={100}>
    <HoverCardTrigger asChild>
      <button type='button' className='flex min-w-0 items-center gap-2 text-start'>
        <UsernameAvatar username={displayName} />
        <span className='max-w-36 truncate font-medium'>{displayName}</span>
      </button>
    </HoverCardTrigger>
    <HoverCardContent align='start' className='w-auto max-w-[calc(100vw-2rem)]'>
      <dl className='grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 whitespace-nowrap'>
        <dt className='flex text-muted-foreground' title='显示名'>
          <UserRound className='size-4' aria-hidden='true' />
          <span className='sr-only'>显示名</span>
        </dt>
        <dd className='whitespace-nowrap'>{displayName}</dd>
        {username && <>
          <dt className='flex text-muted-foreground' title='邮箱或用户名'>
            <AtSign className='size-4' aria-hidden='true' />
            <span className='sr-only'>邮箱或用户名</span>
          </dt>
          <dd className='whitespace-nowrap'>{username}</dd>
        </>}
        {user?.department_name && <>
          <dt className='flex text-muted-foreground' title='部门'>
            <UserRound className='size-4' aria-hidden='true' />
            <span className='sr-only'>部门</span>
          </dt>
          <dd className='whitespace-nowrap'>{user.department_name}</dd>
        </>}
        {user?.role && <>
          <dt className='flex text-muted-foreground' title={roleTitle}>
            <ShieldCheck className='size-4' aria-hidden='true' />
            <span className='sr-only'>{roleTitle}</span>
          </dt>
          <dd className='whitespace-nowrap'>{roleLabel(user.role)}</dd>
        </>}
      </dl>
    </HoverCardContent>
  </HoverCard>
}

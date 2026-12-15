import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import type { UserIdentity } from '@/components/user-display'

export function UsernameAvatar({ username }: { username: string }) {
  const initial = Array.from(username.trim())[0]?.toUpperCase() ?? '?'

  return (
    <Avatar className='size-7' aria-hidden='true'>
      <AvatarFallback className='bg-accent text-xs font-medium text-accent-foreground'>{initial}</AvatarFallback>
    </Avatar>
  )
}

export function ResourceCreator({ user, username }: { user?: UserIdentity | null; username?: string | null }) {
  const displayName = user?.display_name.trim() || user?.username || username
  if (!displayName) return <span className='text-sm text-muted-foreground'>未记录</span>
  return (
    <span className='flex min-w-0 items-center gap-2'>
      <UsernameAvatar username={displayName} />
      <span className='max-w-36 truncate text-sm' title={displayName}>{displayName}</span>
    </span>
  )
}

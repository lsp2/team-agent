import { Avatar, AvatarFallback } from '@/components/ui/avatar'

export function UsernameAvatar({ username }: { username: string }) {
  const initial = Array.from(username.trim())[0]?.toUpperCase() ?? '?'

  return (
    <Avatar className='size-7' aria-hidden='true'>
      <AvatarFallback className='bg-accent text-xs font-medium text-accent-foreground'>{initial}</AvatarFallback>
    </Avatar>
  )
}

export function ResourceCreator({ username }: { username?: string | null }) {
  if (!username) return <span className='text-sm text-muted-foreground'>未记录</span>
  return (
    <div className='flex min-w-0 items-center gap-2'>
      <UsernameAvatar username={username} />
      <span className='max-w-36 truncate text-sm' title={username}>{username}</span>
    </div>
  )
}

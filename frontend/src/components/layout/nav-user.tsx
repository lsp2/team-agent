import type { QueryClient } from '@tanstack/react-query'
import { ChevronsUpDown, KeyRound, LogOut } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { governanceRequest, roleLabel } from '@/features/identity/governance'
import { PasswordDialog } from '@/features/identity/password-dialog'
import { UsernameAvatar } from '@/components/username-avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { type IdentitySession, useSignOut } from '@/features/identity'

type NavUserProps = {
  session: IdentitySession
  sessionClient: QueryClient
}

export function NavUser({ session, sessionClient }: NavUserProps) {
  const { isMobile } = useSidebar()
  const { logout, pending } = useSignOut(sessionClient)
  const [changingPassword, setChangingPassword] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const name = session.display_name || session.username
  const username = session.username || name

  async function changePassword(currentPassword: string, newPassword: string) {
    await governanceRequest<void>(sessionClient, '/api/v1/auth/password', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    })
    toast.success('密码已修改')
  }

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                ref={trigger}
                size='lg'
                aria-label={'账号菜单 ' + name}
                className='data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:!p-0'
              >
                <UsernameAvatar username={username} />
                <div className='grid min-w-0 flex-1 text-start text-sm leading-tight group-data-[collapsible=icon]:hidden'>
                  <span className='truncate font-medium'>{name}</span>
                  {username !== name && <span className='truncate text-xs text-muted-foreground'>{username}</span>}
                </div>
                <ChevronsUpDown className='ms-auto size-4 group-data-[collapsible=icon]:hidden' />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className='w-56 rounded-lg'
              side={isMobile ? 'bottom' : 'right'}
              align='end'
              sideOffset={4}
              onCloseAutoFocus={(event) => { if (changingPassword) event.preventDefault() }}
            >
              <DropdownMenuLabel className='grid gap-0.5'>
                <span className='truncate'>{username}</span>
                <span className='truncate text-xs font-normal text-muted-foreground'>{roleLabel(session.role)}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={pending} onSelect={() => setChangingPassword(true)}>
                <KeyRound aria-hidden='true' />
                修改密码
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={pending}
                onSelect={(event) => {
                  event.preventDefault()
                  void logout()
                }}
              >
                <LogOut />
                {pending ? '正在退出…' : '退出登录'}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
      {changingPassword && <PasswordDialog mode='self' save={changePassword}
        close={() => setChangingPassword(false)} restoreFocus={() => trigger.current?.focus()} />}
    </>
  )
}

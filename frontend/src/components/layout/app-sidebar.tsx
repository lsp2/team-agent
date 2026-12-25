import type { QueryClient } from '@tanstack/react-query'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar'
import { useLayout } from '@/context/layout-provider'
import { hasPermission, type IdentitySession } from '@/features/identity'
import { AppTitle } from './app-title'
import { navGroups } from './data/sidebar-data'
import { NavGroup } from './nav-group'
import { NavUser } from './nav-user'

export function AppSidebar({ route, session, sessionClient }: {
  route: string
  session: IdentitySession
  sessionClient: QueryClient
}) {
  const { collapsible, variant } = useLayout()
  const { isMobile, open } = useSidebar()

  return (
    <Sidebar collapsible={collapsible} variant={variant}>
      <SidebarHeader>
        <AppTitle />
      </SidebarHeader>
      <SidebarContent>
        {navGroups.filter((group) => !group.requiredPermission || hasPermission(session, group.requiredPermission)).map((group) => (
          <NavGroup key={group.title} {...group} href={'/' + route} />
        ))}
      </SidebarContent>
      <SidebarFooter className='border-t border-sidebar-border'>
        <NavUser session={session} sessionClient={sessionClient} />
      </SidebarFooter>
      {!isMobile && (
        <SidebarRail
          className='focus-visible:after:bg-sidebar-ring'
          aria-label='切换侧栏'
          aria-expanded={open}
          title='切换侧栏'
          tabIndex={0}
        />
      )}
    </Sidebar>
  )
}

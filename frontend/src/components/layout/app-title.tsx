import { HiveMark } from '@/components/hive-mark'
import { Link } from '@/lib/router'
import { useAppName, workspaceSubtitle } from '@/context/app-name'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'

export function AppTitle() {
  const { setOpenMobile } = useSidebar()
  const appName = useAppName()

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size='lg' tooltip={appName} className='group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:!p-0' asChild>
          <Link to='/chat' aria-label={appName + '首页'} onClick={() => setOpenMobile(false)}>
            <HiveMark />
            <span className='grid min-w-0 flex-1 gap-0.5 text-start group-data-[collapsible=icon]:hidden'>
              <span className='truncate text-lg font-semibold text-foreground leading-5'>{appName}</span>
              <span className='truncate text-xs leading-4 text-sidebar-muted'>{workspaceSubtitle}</span>
            </span>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

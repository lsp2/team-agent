import { Link } from '@/lib/router'
import { useAppName } from '@/context/app-name'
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
            <span className='relative size-8 shrink-0 rounded-lg bg-primary' aria-hidden='true'>
              <span className='absolute inset-[6px] bg-white [clip-path:polygon(50%_0,98%_26%,76%_39%,50%_25%,24%_39%,2%_26%)]' />
              <span className='absolute inset-[6px] bg-white/80 [clip-path:polygon(2%_36%,45%_59%,45%_100%,2%_77%)]' />
              <span className='absolute inset-[6px] bg-white [clip-path:polygon(55%_59%,98%_36%,98%_77%,55%_100%,55%_79%,78%_66%,78%_58%,55%_71%)]' />
            </span>
            <span className='min-w-0 flex-1 truncate text-start text-sm font-semibold group-data-[collapsible=icon]:hidden'>
              {appName}
            </span>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

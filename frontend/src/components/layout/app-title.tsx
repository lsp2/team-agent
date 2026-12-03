import { BotMessageSquare } from 'lucide-react'
import { Link } from '@/lib/router'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'

export function AppTitle() {
  const { setOpenMobile } = useSidebar()

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size='lg' tooltip='智能体工作台' className='group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:!p-0' asChild>
          <Link to='/overview' aria-label='智能体工作台首页' onClick={() => setOpenMobile(false)}>
            <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground' aria-hidden='true'>
              <BotMessageSquare className='size-5' />
            </span>
            <span className='grid flex-1 text-start text-sm leading-tight group-data-[collapsible=icon]:hidden'>
              <span className='truncate font-bold'>智能体工作台</span>
              <span className='truncate text-xs text-muted-foreground'>内网部署</span>
            </span>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

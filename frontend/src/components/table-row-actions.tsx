import { Ellipsis, Settings, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

type MenuAction = { label: string; run: () => void }

export function TableRowActions({ name, configure, actions, remove }: {
  name: string
  configure: () => void
  actions: MenuAction[]
  remove?: () => void
}) {
  return <div className='flex justify-end gap-1'>
    <Button type='button' variant='outline' size='icon-sm' title='配置' aria-label={'配置 ' + name} onClick={configure}>
      <Settings aria-hidden='true' />
    </Button>
    {actions.length > 0 && <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type='button' variant='outline' size='icon-sm' title='更多' aria-label={'更多操作 ' + name}>
          <Ellipsis aria-hidden='true' />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end'>
        {actions.map(({ label, run }) => <DropdownMenuItem key={label} onSelect={run}>{label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>}
    {remove && <Button type='button' variant='outline' size='icon-sm' className='text-destructive' title='删除'
      aria-label={'删除 ' + name} onClick={remove}>
      <Trash2 aria-hidden='true' />
    </Button>}
  </div>
}

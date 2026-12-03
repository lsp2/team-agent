import { Ellipsis, Settings2, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

type MenuAction = { label: string; run: () => void }

export function TableRowActions({ name, configure, actions, remove, locked = false }: {
  name: string
  configure: () => void
  actions: MenuAction[]
  remove?: () => void
  locked?: boolean
}) {
  return <div className='flex justify-end gap-1'>
    <Button type='button' variant='outline' size='icon-sm' title='配置' aria-label={'配置 ' + name} onClick={configure} disabled={locked}>
      <Settings2 aria-hidden='true' />
    </Button>
    {(locked || actions.length > 0) && <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type='button' variant='outline' size='icon-sm' title='更多' aria-label={'更多操作 ' + name} disabled={locked}>
          <Ellipsis aria-hidden='true' />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end'>
        {actions.map(({ label, run }) => <DropdownMenuItem key={label} onSelect={run}>{label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>}
    {(locked || remove) && <Button type='button' variant='destructive' size='icon-sm' title={locked ? '撤消申请' : '删除'}
      aria-label={(locked ? '撤消申请 ' : '删除 ') + name} onClick={remove} disabled={!remove}>
      <Trash2 aria-hidden='true' />
    </Button>}
  </div>
}

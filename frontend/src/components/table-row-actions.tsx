import { Ellipsis, Settings2, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

type MenuAction = { label: string; run: () => void; variant?: 'destructive' }

export function TableRowActions({ name, configure, configureLabel = '配置', actions, remove, locked = false }: {
  name: string
  configure?: () => void
  configureLabel?: string
  actions: MenuAction[]
  remove?: () => void
  locked?: boolean
}) {
  return <div className='flex justify-end gap-1'>
    {configure && <Button type='button' variant='outline' size='icon-sm' title={configureLabel} aria-label={configureLabel + ' ' + name} onClick={configure} disabled={locked}>
      <Settings2 aria-hidden='true' />
    </Button>}
    {(locked || actions.length > 0) && <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type='button' variant='outline' size='icon-sm' title='更多' aria-label={'更多操作 ' + name} disabled={locked}>
          <Ellipsis aria-hidden='true' />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end'>
        {actions.map(({ label, run, variant }) => <DropdownMenuItem key={label} variant={variant} onSelect={run}>{label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>}
    {(locked || remove) && <Button type='button' variant='destructive' size='icon-sm' title={locked ? '撤消申请' : '删除'}
      aria-label={(locked ? '撤消申请 ' : '删除 ') + name} onClick={remove} disabled={!remove}>
      <Trash2 aria-hidden='true' />
    </Button>}
  </div>
}

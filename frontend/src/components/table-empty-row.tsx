import { Inbox } from 'lucide-react'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { TableCell, TableRow } from '@/components/ui/table'

export function TableEmptyRow({ columns, label = '暂无结果' }: { columns: number; label?: string }) {
  return (
    <TableRow className='[tbody>&]:hover:bg-transparent'>
      <TableCell colSpan={columns} className='h-32 p-0'>
        <Empty role='status' className='p-4 md:p-4'>
          <EmptyHeader>
            <EmptyMedia variant='icon'><Inbox aria-hidden='true' /></EmptyMedia>
            <EmptyTitle className='text-sm'>{label}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </TableCell>
    </TableRow>
  )
}

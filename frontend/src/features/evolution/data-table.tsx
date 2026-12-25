import { Children, type ReactNode } from 'react'
import { Inbox } from 'lucide-react'
import { LoadingIndicator } from '@/components/loading-indicator'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

type Props = {
  label: string
  columns: string[]
  children: ReactNode
  leading?: ReactNode
  pending: boolean
}

export function DataTable({ label, columns, children, leading, pending }: Props) {
  return <Table aria-label={label} aria-busy={pending}>
    <TableHeader>
      <TableRow>
        {leading && <TableHead className='w-10'>{leading}</TableHead>}
        {columns.map(name => <TableHead key={name} className={name === '操作' ? 'text-right' : undefined}>{name}</TableHead>)}
      </TableRow>
    </TableHeader>
    <TableBody>
      {Children.count(children) ? children : (
        <TableRow>
          <TableCell colSpan={columns.length + (leading ? 1 : 0)} className='h-32 p-0'>
            {pending ? (
              <LoadingIndicator compact label={'正在加载' + label} />
            ) : (
              <Empty role='status' className='p-4 md:p-4'>
                <EmptyHeader>
                  <EmptyMedia variant='icon'><Inbox /></EmptyMedia>
                  <EmptyTitle className='text-sm'>暂无结果</EmptyTitle>
                </EmptyHeader>
              </Empty>
            )}
          </TableCell>
        </TableRow>
      )}
    </TableBody>
  </Table>
}

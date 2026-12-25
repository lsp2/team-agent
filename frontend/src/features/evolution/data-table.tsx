import { Children, type ReactNode } from 'react'
import { TableEmptyRow } from '@/components/table-empty-row'
import { TableLoadingRow } from '@/components/table-loading-row'
import { Table, TableBody, TableHead, TableHeader, TableRow } from '@/components/ui/table'

type Props = {
  label: string
  columns: string[]
  children: ReactNode
  leading?: ReactNode
  pending: boolean
}

export function DataTable({ label, columns, children, leading, pending }: Props) {
  const count = columns.length + (leading ? 1 : 0)
  return <Table aria-label={label} aria-busy={pending}>
    <TableHeader>
      <TableRow>
        {leading && <TableHead className='w-10'>{leading}</TableHead>}
        {columns.map(name => <TableHead key={name} className={name === '操作' ? 'text-right' : undefined}>{name}</TableHead>)}
      </TableRow>
    </TableHeader>
    <TableBody>
      {Children.count(children) ? children : pending
        ? <TableLoadingRow columns={count} label={'正在加载' + label} />
        : <TableEmptyRow columns={count} />}
    </TableBody>
  </Table>
}

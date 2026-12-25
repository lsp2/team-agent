import { TableEmptyRow } from '@/components/table-empty-row'
import { TablePagination, useLocalTablePage } from '@/components/table-pagination'
import { useState } from 'react'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ModuleTabs } from '@/components/module-tabs'
import { resourceViews } from '@/config/resource-views'
import type { WorkspaceModule } from '@/state/queries'

export function ResourceListPage({ item }: { item: WorkspaceModule }) {
  const views = resourceViews[item.id] ?? [
    { name: item.title, columns: ['名称', '状态'], empty: '目录尚未接入' },
  ]
  const [selected, setSelected] = useState('')
  const active = views.find((view) => view.name === selected) ?? views[0]

  const page = useLocalTablePage(active.rows ?? [], active.name)

  return (
    <div className='flex min-w-0 flex-col gap-4'>
      {views.length > 1 ? (
        <ModuleTabs labels={views.map((view) => view.name)} value={active.name} onChange={setSelected} />
      ) : (
        <div className='flex items-center gap-2 border-b pb-3'>
          <h2 className='text-sm font-semibold'>{active.name}</h2>
          <span className='text-xs text-muted-foreground'>{active.columns.length} 个字段</span>
        </div>
      )}
      <Table aria-label={active.name}>
        <TableHeader>
          <TableRow>{active.columns.map((column) => <TableHead key={column}>{column}</TableHead>)}</TableRow>
        </TableHeader>
        <TableBody>
          {!page.rows.length && <TableEmptyRow columns={active.columns.length} label={active.empty} />}
          {page.rows.map((row, index) => <TableRow key={index}>
            {row.map((value, column) => <TableCell key={column}>{value}</TableCell>)}
          </TableRow>)}
        </TableBody>
      </Table>
      <TablePagination {...page.pagination} />
    </div>
  )
}

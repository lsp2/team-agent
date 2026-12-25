import { LoadingIndicator } from '@/components/loading-indicator'
import { TableCell, TableRow } from '@/components/ui/table'

export function TableLoadingRow({ columns, label }: { columns: number; label: string }) {
  return (
    <TableRow className='[tbody>&]:hover:bg-transparent'>
      <TableCell colSpan={columns} className='p-0'>
        <LoadingIndicator compact label={label} className='min-h-32' />
      </TableCell>
    </TableRow>
  )
}

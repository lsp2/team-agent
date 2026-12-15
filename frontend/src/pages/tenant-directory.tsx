import { useQuery, type QueryClient } from '@tanstack/react-query'
import { StatusBadge } from '@/components/status-badge'
import { TableEmptyState } from '@/components/table-empty-state'
import { TableRefresh } from '@/components/table-filter'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { governanceRequest } from '@/features/identity/governance'

type Tenant = { id: string; name: string; enabled: boolean }
type TenantPage = { items: Tenant[]; total: number }

export function TenantDirectoryPage({ sessionClient }: { sessionClient: QueryClient }) {
  const paging = useServerTablePage()
  const directory = useQuery({
    queryKey: ['governance', 'tenants', paging.offset, paging.pageSize],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ offset: String(paging.offset), limit: String(paging.pageSize) })
      return governanceRequest<TenantPage>(sessionClient, '/api/v1/governance/tenants?' + params, { signal })
    },
  })
  const tenants = directory.data?.items ?? []

  return (
    <section className='flex min-w-0 flex-col gap-4' aria-label='租户列表'>
      <div className='flex justify-end'>
        <TableRefresh busy={directory.isFetching} refresh={() => void directory.refetch()} />
      </div>
      {directory.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载租户…</p>}
      {directory.isError && <Alert variant='destructive'><AlertDescription>{directory.error.message}</AlertDescription></Alert>}
      {directory.isSuccess && (tenants.length ? (
        <Table aria-label='租户'>
          <TableHeader>
            <TableRow><TableHead>租户名称</TableHead><TableHead>租户标识</TableHead><TableHead>状态</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {tenants.map((tenant) => (
              <TableRow key={tenant.id}>
                <TableCell className='font-medium'>{tenant.name}</TableCell>
                <TableCell>{tenant.id}</TableCell>
                <TableCell>
                  <StatusBadge tone={tenant.enabled ? 'success' : 'neutral'}>{tenant.enabled ? '已启用' : '已停用'}</StatusBadge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : <TableEmptyState />)}
      {directory.isSuccess && <TablePagination {...paging}
        pageCount={tablePageCount(directory.data.total, paging.pageSize)} pending={directory.isFetching} />}
    </section>
  )
}

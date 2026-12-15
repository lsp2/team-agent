import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatTableDate } from '@/lib/table-date'

type RuntimeInstance = {
  id: string
  role: 'worker' | 'combined'
  online: boolean
  started_at: string
  sampled_at: string
  slots: number
  active: number
  cpu_percent: number | null
  rss_bytes: number | null
  input_tokens: number
  output_tokens: number
  total_tokens: number
  requests: number
  estimated_requests: number
}

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })

export function RuntimesPage({ scope }: { scope: string }) {
  const paging = useServerTablePage()
  const query = useQuery({
    queryKey: ['runtimes', scope, paging.offset, paging.pageSize],
    queryFn: async ({ signal }): Promise<{ items: RuntimeInstance[]; total: number }> => {
      const response = await fetch(`/api/v1/runtimes?offset=${paging.offset}&limit=${paging.pageSize}`, { signal })
      if (!response.ok) throw new Error('无法读取运行时实例')
      return response.json()
    },
    placeholderData: keepPreviousData,
    refetchInterval: 10_000,
    retry: false,
  })
  const rows = query.data?.items ?? []
  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <p className='text-sm text-muted-foreground'>每 10 秒更新。CPU 和内存按进程采集，Token 为本租户的对话累计用量。</p>
        <Button variant='outline' size='sm' disabled={query.isFetching} onClick={() => void query.refetch()}>
          <RefreshCw />刷新
        </Button>
      </div>
      {query.isError && <Alert variant='destructive'>
        <AlertTitle>运行时状态获取失败</AlertTitle>
        <AlertDescription>请点击刷新重试。</AlertDescription>
      </Alert>}
      {query.isPending ? <Skeleton className='h-36 w-full' aria-label='正在加载运行时实例' /> : query.data && <>
        <Table aria-label='运行时实例'>
          <TableHeader><TableRow>
            <TableHead>实例</TableHead>
            <TableHead>状态</TableHead>
            <TableHead>执行中 / 容量</TableHead>
            <TableHead>CPU</TableHead>
            <TableHead>内存</TableHead>
            <TableHead>累计 Token</TableHead>
            <TableHead>模型请求</TableHead>
            <TableHead>启动时间</TableHead>
            <TableHead>最近采样</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((item) => (
              <TableRow key={item.id}>
                <TableCell>
                  <div>{item.role === 'combined' ? 'API / 对话 Worker' : '对话 Worker'}</div>
                  <div className='font-mono text-xs text-muted-foreground' title={item.id}>{item.id.slice(0, 8)}</div>
                </TableCell>
                <TableCell><Badge variant={item.online ? 'default' : 'secondary'}>{item.online ? '在线' : '离线'}</Badge></TableCell>
                <TableCell>{item.online ? `${item.active} / ${item.slots}` : '—'}</TableCell>
                <TableCell>{item.cpu_percent === null ? '—' : `${number.format(item.cpu_percent)}%`}</TableCell>
                <TableCell>{item.rss_bytes === null ? '—' : `${number.format(item.rss_bytes / 1024 ** 2)} MiB`}</TableCell>
                <TableCell>
                  <div>{number.format(item.total_tokens)}</div>
                  <div className='text-xs text-muted-foreground'>
                    输入 {number.format(item.input_tokens)} / 输出 {number.format(item.output_tokens)}
                  </div>
                </TableCell>
                <TableCell>
                  {number.format(item.requests)}
                  {item.estimated_requests > 0 && <div className='text-xs text-muted-foreground'>
                    {number.format(item.estimated_requests)} 次估算
                  </div>}
                </TableCell>
                <TableCell>{formatTableDate(item.started_at)}</TableCell>
                <TableCell>{formatTableDate(item.sampled_at)}</TableCell>
              </TableRow>
            ))}
            {!rows.length && <TableRow><TableCell colSpan={9} className='h-24 text-center'>暂无结果</TableCell></TableRow>}
          </TableBody>
        </Table>
        <TablePagination {...paging} pageCount={tablePageCount(query.data.total, paging.pageSize)} pending={query.isFetching} />
      </>}
    </div>
  )
}

import { useState } from 'react'
import { Boxes, ChartColumn, ClipboardCheck, MessageSquare } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import { formatTableDate } from '@/lib/table-date'
import { useOverviewLocalFiles, useOverviewUsage, useOverviewUsers, useOverviewWorkRecords, type OverviewStatus, type UsagePoint, type UsageRange } from '@/state/queries'
import { UserDisplay } from '@/components/user-display'
import { ResourceCreator } from '@/components/username-avatar'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { TableEmptyState } from '@/components/table-empty-state'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Card as NovaCard, CardAction as NovaCardAction, CardContent as NovaCardContent,
  CardDescription as NovaCardDescription, CardHeader as NovaCardHeader,
} from '@/components/ui/radix-nova-card'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const metrics = [
  { key: 'sessions', label: '会话总数', icon: MessageSquare },
  { key: 'active_agents', label: '近 7 日活跃智能体', icon: ChartColumn },
  { key: 'agents', label: '智能体总数', icon: Boxes },
  { key: 'pending_approvals', label: '待审批', icon: ClipboardCheck },
] as const

const periods: Record<UsageRange, string> = {
  today: '今日', yesterday: '昨日', '7d': '近7天', '30d': '近30天', month: '本月',
}
const status: Record<string, { label: string; tone: StatusTone }> = {
  running: { label: '运行中', tone: 'info' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '失败', tone: 'danger' },
  interrupted: { label: '已中断', tone: 'neutral' },
}
const fileProcessingStatus: Record<'running' | 'success' | 'failed', { label: string; tone: StatusTone }> = {
  running: { label: '执行中', tone: 'info' },
  success: { label: '成功', tone: 'success' },
  failed: { label: '失败', tone: 'danger' },
}
const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })
const number = new Intl.NumberFormat('zh-CN')
const chartKeys = [
  { key: 'requests', title: 'API requests', label: '请求数', theme: { light: '#2563eb', dark: '#60a5fa' } },
  { key: 'total_tokens', title: 'Tokens', label: 'Token 用量', theme: { light: '#ea730c', dark: '#fb923c' } },
] as const

function RecordRangeSelect({ label, value, onChange }: {
  label: string; value: UsageRange; onChange: (value: UsageRange) => void
}) {
  return <Select value={value} onValueChange={(next) => onChange(next as UsageRange)}>
    <SelectTrigger size='sm' aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent>{Object.entries(periods).map(([key, name]) => <SelectItem key={key} value={key}>{name}</SelectItem>)}</SelectContent>
  </Select>
}

function UsageChart({ metric, points, total, loading }: {
  metric: (typeof chartKeys)[number]
  points: UsagePoint[]
  total?: number
  loading: boolean
}) {
  const { key, title, label, theme } = metric
  const config = { [key]: { label, theme } } satisfies ChartConfig
  const labels = new Map(points.map((point) => [point.at, point.label]))
  const axes = [
    <CartesianGrid key='grid' vertical={false} />,
    <XAxis key='x' dataKey='at' tickLine={false} axisLine={false} tickMargin={8}
      tickFormatter={(at: string) => labels.get(at) ?? at} />,
    <YAxis key='y' tickLine={false} axisLine={false} allowDecimals={false} width={52}
      tickFormatter={(value: number) => compact.format(value)} />,
    <ChartTooltip key='tooltip' cursor={key === 'total_tokens'}
      content={<ChartTooltipContent labelFormatter={(at) => labels.get(String(at)) ?? at} />} />,
  ]

  return (
    <Card className='min-w-0'>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription className='text-2xl font-semibold tabular-nums text-foreground'>{loading ? <Skeleton className='h-7 w-24' /> : total == null ? '—' : number.format(total)}</CardDescription>
      </CardHeader>
      <CardContent>
        <ChartContainer config={config} className='h-56 w-full'>
          {key === 'requests' ? (
            <LineChart accessibilityLayer data={points} margin={{ right: 12 }}>
              {axes}
              <Line type='monotone' dataKey={key} stroke='var(--color-requests)' strokeWidth={2}
                dot={points.length === 1} isAnimationActive={false} />
            </LineChart>
          ) : (
            <BarChart accessibilityLayer data={points} margin={{ right: 12 }}>
              {axes}
              <Bar dataKey={key} fill='var(--color-total_tokens)' radius={[4, 4, 0, 0]} isAnimationActive={false} />
            </BarChart>
          )}
        </ChartContainer>
      </CardContent>
    </Card>
  )
}

function UsageTableLoading({ columns }: { columns: number }) {
  return <>{Array.from({ length: 3 }, (_, row) => <TableRow key={row}>
    {Array.from({ length: columns }, (_, column) => <TableCell key={column}>
      <Skeleton className={column === 0 ? 'h-7 w-28' : 'h-4 w-16'} />
    </TableCell>)}
  </TableRow>)}</>
}

export function OverviewPage({ scope, data, loading, failed, onRetry }: {
  scope: string; data?: OverviewStatus; loading: boolean; failed: boolean; onRetry: () => void
}) {
  const [range, setRange] = useState<UsageRange>('7d')
  const [workRange, setWorkRange] = useState<UsageRange>('7d')
  const [fileRange, setFileRange] = useState<UsageRange>('7d')
  const usage = useOverviewUsage(scope, range)
  const paging = useServerTablePage(range)
  const workPaging = useServerTablePage(workRange)
  const filePaging = useServerTablePage(fileRange)
  const workRecords = useOverviewWorkRecords(scope, workRange, workPaging.offset, workPaging.pageSize)
  const localFiles = useOverviewLocalFiles(scope, fileRange, filePaging.offset, filePaging.pageSize)
  const users = useOverviewUsers(scope, range, paging.offset, paging.pageSize)
  const report = usage.data

  return (
    <div className='flex min-w-0 flex-col gap-5'>
      <div className='grid grid-cols-2 gap-4 xl:grid-cols-4'>
        {metrics.map(({ key, label, icon: Icon }) => (
          <NovaCard key={key}>
            <NovaCardHeader>
              <NovaCardDescription>{label}</NovaCardDescription>
              <NovaCardAction className='grid size-8 place-items-center rounded-lg bg-muted text-secondary-foreground'><Icon aria-hidden='true' className='size-[18px]' /></NovaCardAction>
            </NovaCardHeader>
            <NovaCardContent className='text-2xl font-semibold leading-none tabular-nums'>
              {loading && !data ? <Skeleton className='h-6 w-20' /> : data ? number.format(data.metrics[key]) : '—'}
            </NovaCardContent>
          </NovaCard>
        ))}
      </div>

      {failed && <Alert variant='destructive'><AlertDescription className='flex items-center justify-between'>无法加载概览统计。<Button variant='outline' size='sm' onClick={onRetry}>重试</Button></AlertDescription></Alert>}
      <section className='flex min-w-0 flex-col gap-4' aria-labelledby='overview-usage'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h2 id='overview-usage' className='text-base font-semibold'>平台用量</h2>
          <Select value={range} onValueChange={(value) => setRange(value as UsageRange)}>
            <SelectTrigger size='sm' aria-label='用量统计时间'><SelectValue /></SelectTrigger>
            <SelectContent>
              {Object.entries(periods).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {usage.isError && <Alert variant='destructive'><AlertDescription>无法加载平台用量。</AlertDescription></Alert>}
        <div className='grid min-w-0 gap-4 lg:grid-cols-2' aria-busy={usage.isFetching}>
          {chartKeys.map((metric) => (
            <UsageChart key={metric.key} metric={metric} points={report?.series ?? []} total={report?.totals[metric.key]} loading={usage.isPending} />
          ))}
        </div>
        <section className='min-w-0 space-y-4' aria-label='用户用量'>
          {users.isError && <Alert variant='destructive'><AlertDescription>无法加载用户用量。</AlertDescription></Alert>}
          <Table aria-label='用户 Token 消耗'>
            <TableHeader><TableRow>
              <TableHead>用户</TableHead>
              <TableHead className='text-right'>API requests</TableHead>
              <TableHead className='text-right'>输入 Token</TableHead>
              <TableHead className='text-right'>输出 Token</TableHead>
              <TableHead className='text-right'>总 Token</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {users.isPending ? <UsageTableLoading columns={5} /> : users.data?.items.length ? users.data.items.map((user) => (
                <TableRow key={user.user_id}>
                  <TableCell>
                    {user.display_name || user.username
                      ? <ResourceCreator user={{ username: user.username ?? '', display_name: user.display_name ?? '', role: null }} />
                      : '已移除的用户'}
                  </TableCell>
                  <TableCell className='text-right tabular-nums'>{number.format(user.requests)}</TableCell>
                  <TableCell className='text-right tabular-nums'>{number.format(user.input_tokens)}</TableCell>
                  <TableCell className='text-right tabular-nums'>{number.format(user.output_tokens)}</TableCell>
                  <TableCell className='text-right font-medium tabular-nums'>{number.format(user.total_tokens)}</TableCell>
                </TableRow>
              )) : <TableRow><TableCell colSpan={5}><TableEmptyState /></TableCell></TableRow>}
            </TableBody>
          </Table>
          <TablePagination {...paging}
            pageCount={tablePageCount(users.data?.total ?? 0, paging.pageSize)} pending={users.isFetching} />
        </section>
      </section>

      <section className='min-w-0 space-y-4' aria-labelledby='overview-recent-runs'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h2 id='overview-recent-runs' className='text-base font-semibold'>智能体工作记录</h2>
          <RecordRangeSelect label='智能体工作记录时间范围' value={workRange} onChange={setWorkRange} />
        </div>
        {workRecords.isError && <Alert variant='destructive'><AlertDescription>无法加载智能体工作记录。</AlertDescription></Alert>}
        <Table aria-label='智能体工作记录'>
          <TableHeader><TableRow>
            <TableHead>用户</TableHead>
            <TableHead>智能体</TableHead>
            <TableHead>类型</TableHead>
            <TableHead>状态</TableHead>
            <TableHead>开始时间</TableHead>
            <TableHead className='text-right'>结束耗时</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {workRecords.isPending ? <UsageTableLoading columns={6} /> : workRecords.data?.items.length ? workRecords.data.items.map((run) => {
              const state = status[run.status]
              return <TableRow key={run.kind + ':' + run.id}>
                <TableCell><UserDisplay user={run.user} /></TableCell>
                <TableCell>{run.agent_name}</TableCell>
                <TableCell>{run.kind === 'chat' ? '对话' : '自动化'}</TableCell>
                <TableCell><StatusBadge tone={state?.tone ?? 'neutral'}>{state?.label ?? run.status}</StatusBadge></TableCell>
                <TableCell className='tabular-nums'><time dateTime={run.at}>{formatTableDate(run.at)}</time></TableCell>
                <TableCell className='text-right tabular-nums'>{run.duration_seconds == null ? '—' : run.duration_seconds.toFixed(2) + ' s'}</TableCell>
              </TableRow>
            }) : <TableRow><TableCell colSpan={6}><TableEmptyState /></TableCell></TableRow>}
          </TableBody>
        </Table>
        <TablePagination page={workPaging.page}
          pageCount={tablePageCount(workRecords.data?.total ?? 0, workPaging.pageSize)} pageSize={workPaging.pageSize}
          onPageSizeChange={workPaging.onPageSizeChange} onPageChange={workPaging.onPageChange} pending={workRecords.isFetching} />
      </section>

      <section className='min-w-0 space-y-4' aria-labelledby='overview-local-file-records'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h2 id='overview-local-file-records' className='text-base font-semibold'>本地文件处理记录</h2>
          <RecordRangeSelect label='本地文件处理记录时间范围' value={fileRange} onChange={setFileRange} />
        </div>
        {localFiles.isError && <Alert variant='destructive'><AlertDescription>无法加载本地文件处理记录。</AlertDescription></Alert>}
        <Table aria-label='本地文件处理记录'>
          <TableHeader><TableRow>
            <TableHead>文件名</TableHead>
            <TableHead>用户</TableHead>
            <TableHead>开始时间</TableHead>
            <TableHead>处理概要</TableHead>
            <TableHead>状态</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {localFiles.isPending ? <UsageTableLoading columns={5} /> : localFiles.data?.items.length ? localFiles.data.items.map((item) => {
              const state = fileProcessingStatus[item.status]
              return <TableRow key={item.id}>
                <TableCell className='max-w-72 break-all font-medium'>{item.file_name}</TableCell>
                <TableCell><UserDisplay user={item.user} /></TableCell>
                <TableCell className='whitespace-nowrap tabular-nums'><time dateTime={item.started_at}>{formatTableDate(item.started_at)}</time></TableCell>
                <TableCell>{item.summary}</TableCell>
                <TableCell><StatusBadge tone={state.tone}>{state.label}</StatusBadge></TableCell>
              </TableRow>
            }) : <TableRow><TableCell colSpan={5}><TableEmptyState /></TableCell></TableRow>}
          </TableBody>
        </Table>
        <TablePagination page={filePaging.page}
          pageCount={tablePageCount(localFiles.data?.total ?? 0, filePaging.pageSize)} pageSize={filePaging.pageSize}
          onPageSizeChange={filePaging.onPageSizeChange} onPageChange={filePaging.onPageChange} pending={localFiles.isFetching} />
      </section>
    </div>
  )
}

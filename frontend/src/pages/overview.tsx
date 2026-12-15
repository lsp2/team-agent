import { useState } from 'react'
import { Boxes, ChartColumn, ClipboardCheck, MessageSquare } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import { formatTableDate } from '@/lib/table-date'
import { useOverviewUsage, useOverviewUsers, type OverviewStatus, type UsagePoint, type UsageRange } from '@/state/queries'
import { UserDisplay } from '@/components/user-display'
import { ResourceCreator } from '@/components/username-avatar'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { TableEmptyState } from '@/components/table-empty-state'
import { TablePagination, tablePageCount, useLocalTablePage, useServerTablePage } from '@/components/table-pagination'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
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
const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })
const number = new Intl.NumberFormat('zh-CN')
const chartKeys = [
  { key: 'requests', title: 'API requests', label: '请求数', light: '#2563eb', dark: '#60a5fa' },
  { key: 'total_tokens', title: 'Tokens', label: 'Token 用量', light: '#0f766e', dark: '#2dd4bf' },
] as const

function UsageChart({ metric, points, total }: {
  metric: (typeof chartKeys)[number]
  points: UsagePoint[]
  total: number
}) {
  const { key, title, label, light, dark } = metric
  const config = { [key]: { label, theme: { light, dark } } } satisfies ChartConfig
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
    <Card className='min-w-0 shadow'>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription className='text-2xl font-semibold tabular-nums text-foreground'>{number.format(total)}</CardDescription>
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

export function OverviewPage({ scope, data }: { scope: string; data: OverviewStatus }) {
  const [range, setRange] = useState<UsageRange>('7d')
  const usage = useOverviewUsage(scope, range)
  const paging = useServerTablePage(range)
  const users = useOverviewUsers(scope, range, paging.offset, paging.pageSize)
  const recent = useLocalTablePage(data.recent_runs)
  const report = usage.data

  return (
    <div className='flex min-w-0 flex-col gap-5'>
      <div className='grid grid-cols-2 gap-4 xl:grid-cols-4'>
        {metrics.map(({ key, label, icon: Icon }) => (
          <Card key={key} className='shadow'>
            <CardHeader>
              <CardDescription>{label}</CardDescription>
              <CardAction><Icon aria-hidden='true' className='size-4 text-muted-foreground' /></CardAction>
              <CardTitle className='text-2xl tabular-nums'>{number.format(data.metrics[key])}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>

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
        <div className='grid min-w-0 gap-4 lg:grid-cols-2'>
          {usage.isPending && chartKeys.map(({ key }) => <Skeleton key={key} className='h-80 w-full' />)}
          {report && chartKeys.map((metric) => (
            <UsageChart key={metric.key} metric={metric} points={report.series} total={report.totals[metric.key]} />
          ))}
        </div>
        {report && (report.totals.historical_samples > 0 || report.totals.estimated_requests > 0) && (
          <p className='text-xs text-muted-foreground'>
            {report.totals.estimated_requests > 0 && number.format(report.totals.estimated_requests) + ' 次请求的 Token 为估算。'}
            {report.totals.historical_samples > 0 && '历史对话仅保留各轮最后一次 Token 用量，历史请求数未计入。'}
          </p>
        )}

        <section className='min-w-0 space-y-4' aria-labelledby='overview-user-usage'>
          <h2 id='overview-user-usage' className='text-base font-semibold'>用户 Token 消耗</h2>
          {users.isError && <Alert variant='destructive'><AlertDescription>无法加载用户用量。</AlertDescription></Alert>}
          {users.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载用户用量…</p>}
          {users.isSuccess && (users.data.items.length ? (
            <Table aria-label='用户 Token 消耗'>
              <TableHeader><TableRow>
                <TableHead>用户</TableHead>
                <TableHead className='text-right'>API requests</TableHead>
                <TableHead className='text-right'>输入 Token</TableHead>
                <TableHead className='text-right'>输出 Token</TableHead>
                <TableHead className='text-right'>总 Token</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {users.data.items.map((user) => (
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
                ))}
              </TableBody>
            </Table>
          ) : <TableEmptyState />)}
          {users.isSuccess && <TablePagination {...paging}
            pageCount={tablePageCount(users.data.total, paging.pageSize)} pending={users.isFetching} />}
        </section>
      </section>

      <section className='min-w-0 space-y-4' aria-labelledby='overview-recent-runs'>
        <h2 id='overview-recent-runs' className='text-base font-semibold'>最近运行记录</h2>
        {recent.rows.length ? (
          <Table aria-label='最近运行记录'>
            <TableHeader><TableRow>
              <TableHead>用户</TableHead>
              <TableHead>智能体</TableHead>
              <TableHead>类型</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>开始时间</TableHead>
              <TableHead className='text-right'>结束耗时</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {recent.rows.map((run) => {
                const state = status[run.status]
                return <TableRow key={run.kind + ':' + run.id}>
                  <TableCell><UserDisplay user={run.user} /></TableCell>
                  <TableCell>{run.agent_name}</TableCell>
                  <TableCell>{run.kind === 'chat' ? '对话' : '自动化'}</TableCell>
                  <TableCell><StatusBadge tone={state?.tone ?? 'neutral'}>{state?.label ?? run.status}</StatusBadge></TableCell>
                  <TableCell className='tabular-nums'><time dateTime={run.at}>{formatTableDate(run.at)}</time></TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {run.duration_seconds == null ? '—' : run.duration_seconds.toFixed(2) + ' s'}
                  </TableCell>
                </TableRow>
              })}
            </TableBody>
          </Table>
        ) : <TableEmptyState />}
        <TablePagination {...recent.pagination} />
      </section>
    </div>
  )
}

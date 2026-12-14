import { TablePagination, useLocalTablePage } from '@/components/table-pagination'
import { ArrowRight, Boxes, ChartColumn, ClipboardCheck, History, MessageSquare } from 'lucide-react'
import { Link } from '@/lib/router'
import { ModuleIcon } from '@/components/module-icon'
import { Panel } from '@/components/panel'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useBrowserStatus } from '@/features/browser-extension/use-browser-status'
import { formatTableDate } from '@/lib/table-date'
import type { OverviewStatus } from '@/state/queries'

const metrics = [
  { key: 'sessions', name: '会话总数', icon: MessageSquare },
  { key: 'active_agents', name: '活跃智能体', icon: ChartColumn },
  { key: 'agents', name: '智能体总数', icon: Boxes },
  { key: 'pending_approvals', name: '配置待审批', icon: ClipboardCheck },
] as const

const resources = [
  { key: 'templates', name: '模板', path: 'agents' },
  { key: 'expert_teams', name: '专家团', path: 'teams' },
  { key: 'skills', name: '技能', path: 'skills' },
  { key: 'knowledge_libraries', name: '知识库', path: 'knowledge' },
  { key: 'automation_tasks', name: '我的自动化任务', path: 'automation' },
] as const

const status: Record<string, { label: string; tone: StatusTone }> = {
  running: { label: '运行中', tone: 'info' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '失败', tone: 'danger' },
  interrupted: { label: '已中断', tone: 'neutral' },
}
const number = new Intl.NumberFormat('zh-CN')

const flow = [
  { id: 'workflow', title: '工作流', detail: '定义节点与输入参数' },
  { id: 'business', title: '业务中心', detail: '绑定工作流与交付目标' },
  { id: 'tasks', title: '任务中心', detail: '查看任务实例与执行结果' },
]

const shortcuts = [
  { id: 'agents', title: '智能体' },
  { id: 'knowledge', title: '知识库' },
  { id: 'collaboration', title: '任务看板' },
]

export function OverviewPage({ data }: { data: OverviewStatus }) {
  const recent = useLocalTablePage(data.recent_runs, '', 5)
  const browser = useBrowserStatus()
  const { services, usage } = data
  const modelCount = services.model_providers
  const serviceRows = [
    {
      id: 'platform',
      name: '模型服务',
      value: modelCount === null ? '—' : modelCount ? number.format(modelCount) + ' 家已配置' : '未配置',
    },
    { id: 'knowledge', name: '知识库检索', value: services.knowledge ? 'BM25 可用' : '—' },
    {
      id: 'connectors',
      name: '浏览器扩展',
      value: browser.isPending ? '正在检查' : browser.data ? (browser.data.taskWindows ? '已连接' : '待更新') : '未连接',
    },
  ]
  return (
    <div className='flex flex-col gap-5'>
      <div className='grid gap-5 xl:grid-cols-[minmax(0,2.1fr)_minmax(270px,1fr)]'>
        <Card className='gap-0 overflow-hidden py-0'>
          <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-2'>
            <h2 className='text-base font-semibold'>运行概况</h2>
            <span id='metric-state' className='text-xs text-muted-foreground'>
              按当前账号权限统计，活跃智能体统计近 7 日
            </span>
          </CardHeader>
          <CardContent className='px-2 pb-4 pt-3'>
            <section
              aria-label='运行指标'
              aria-describedby='metric-state'
              className='grid grid-cols-2 sm:grid-cols-4'
            >
              {metrics.map((metric, index) => {
                const value = data.metrics[metric.key]
                return (
                  <div
                    key={metric.key}
                    className={`px-3 py-1 sm:px-4 ${index ? 'sm:border-l' : ''}`}
                  >
                    <div className='flex items-center gap-2 text-xs text-muted-foreground'>
                      <metric.icon className='size-4' />
                      {metric.name}
                    </div>
                    <strong className='mt-2 block text-[30px] font-medium leading-9'>
                      {value === null ? '—' : number.format(value)}
                    </strong>
                  </div>
                )
              })}
            </section>
          </CardContent>
        </Card>

        <Card className='flex flex-col justify-between gap-0 bg-accent/55 py-0'>
          <div className='flex items-center gap-3 p-5'>
            <span className='grid size-10 place-items-center rounded-xl border border-primary/15 bg-card text-primary'>
              <MessageSquare className='size-5' />
            </span>
            <h2 className='text-base font-semibold'>对话工作区</h2>
          </div>
          <div className='flex items-center justify-between gap-3 px-5 pb-5'>
            <p className='text-sm text-muted-foreground'>会话与调用预览</p>
            <Button asChild size='sm'>
              <Link to='/chat'>
                进入对话
                <ArrowRight />
              </Link>
            </Button>
          </div>
        </Card>
      </div>

      <div className='grid gap-5 xl:grid-cols-[minmax(0,2.1fr)_minmax(270px,1fr)]'>
        <div className='flex min-w-0 flex-col gap-5'>
          <Panel title='业务执行路径'>
            <div className='grid gap-2 md:grid-cols-3'>
              {flow.map((step) => (
                <Link
                  key={step.id}
                  to={'/' + step.id}
                  className='group relative rounded-lg border bg-card p-4 hover:border-primary/40 hover:bg-accent/30'
                >
                  <div className='mb-4 flex items-center justify-between'>
                    <ModuleIcon id={step.id} className='size-5 text-primary' />
                    <ArrowRight className='size-4 text-muted-foreground group-hover:text-primary' />
                  </div>
                  <h3 className='font-semibold'>{step.title}</h3>
                  <p className='mt-1 text-xs leading-5 text-muted-foreground'>{step.detail}</p>
                </Link>
              ))}
            </div>
          </Panel>

          <Panel
            title='最近运行记录'
            action={
              <Button asChild variant='link' size='sm' className='h-auto p-0'>
                <Link to='/runtimes'>
                  运行时实例
                  <ArrowRight />
                </Link>
              </Button>
            }
          >
            {data.recent_runs.length ? <Table aria-label='最近运行记录'>
              <TableHeader><TableRow><TableHead>名称</TableHead><TableHead>类型</TableHead><TableHead>状态</TableHead><TableHead>时间</TableHead></TableRow></TableHeader>
              <TableBody>
                {recent.rows.map((run) => {
                  const state = status[run.status]
                  return <TableRow key={run.kind + ':' + run.id}>
                    <TableCell className='min-w-40 max-w-xs'>
                      <span className='block truncate font-medium' title={run.title}>{run.title}</span>
                      <span className='block truncate text-xs text-muted-foreground'>{run.agent_name}</span>
                    </TableCell>
                    <TableCell>{run.kind === 'chat' ? '对话' : '自动化'}</TableCell>
                    <TableCell><StatusBadge tone={state?.tone ?? 'neutral'}>{state?.label ?? run.status}</StatusBadge></TableCell>
                    <TableCell className='whitespace-nowrap tabular-nums'><time dateTime={run.at}>{formatTableDate(run.at)}</time></TableCell>
                  </TableRow>
                })}
              </TableBody>
            </Table> : (
              <div className='flex items-center justify-center gap-2 rounded-lg bg-muted py-7 text-muted-foreground'>
                <History className='size-5' />
                暂无运行记录
              </div>
            )}
            <TablePagination {...recent.pagination} />
          </Panel>
        </div>

        <div className='flex min-w-0 flex-col gap-5'>
          <Panel title='服务接入'>
            <dl className='divide-y'>
              {serviceRows.map((row) => (
                <div key={row.id} className='flex min-h-11 items-center justify-between gap-3 py-2'>
                  <dt>{row.name}</dt>
                  <dd>
                    <Link
                      to={'/' + row.id}
                      aria-label={`${row.name}，${row.value}`}
                      className='flex items-center gap-1.5 text-xs text-muted-foreground hover:text-primary'
                    >
                      {row.value}
                      <ArrowRight className='size-3.5' />
                    </Link>
                  </dd>
                </div>
              ))}
            </dl>
          </Panel>

          <Panel title='常用模块'>
            <div className='flex flex-wrap gap-2'>
              {shortcuts.map((item) => (
                <Button key={item.id} asChild variant='outline' size='sm'>
                  <Link to={'/' + item.id}>
                    <ModuleIcon id={item.id} className='size-4' />
                    {item.title}
                  </Link>
                </Button>
              ))}
            </div>
          </Panel>
        </div>
      </div>

      <div className='grid gap-5 md:grid-cols-2'>
        <Panel title='资源分布'>
          {Object.values(data.resources).some((value) => value !== null) ? (
            <dl className='divide-y text-sm'>
              {resources.map(({ key, name, path }) => {
                const value = data.resources[key]
                if (value === null) return null
                return (
                  <div key={key} className='flex items-center justify-between gap-3 py-2'>
                    <dt><Link to={'/' + path} className='hover:underline'>{name}</Link></dt>
                    <dd className='font-medium tabular-nums'>{number.format(value)}</dd>
                  </div>
                )
              })}
            </dl>
          ) : <p className='text-sm text-muted-foreground'>暂无可查看的资源</p>}
        </Panel>
        <Panel title='模型用量'>
          {usage ? (
            <>
              <p className='text-xs text-muted-foreground'>
                近 7 日对话上下文{usage.estimated_turns ? `，${number.format(usage.estimated_turns)} 轮含估算` : ''}
              </p>
              <dl className='grid grid-cols-2 gap-3 pt-3 sm:grid-cols-3'>
                {([
                  ['输入 Token', usage.input_tokens],
                  ['输出 Token', usage.output_tokens],
                  ['已记录轮次', usage.turns],
                ] as const).map(([label, value]) => (
                  <div key={label} className='space-y-1'>
                    <dt className='text-sm text-muted-foreground'>{label}</dt>
                    <dd className='font-medium tabular-nums'>{number.format(value)}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : <p className='text-sm text-muted-foreground'>暂无可查看的模型用量</p>}
        </Panel>
      </div>
    </div>
  )
}

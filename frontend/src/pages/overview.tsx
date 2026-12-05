import { Activity, ArrowRight, Boxes, ClipboardCheck, MessageSquare } from 'lucide-react'
import { ModuleIcon } from '@/components/module-icon'
import { Panel } from '@/components/panel'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { TableEmptyState } from '@/components/table-empty-state'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useBrowserStatus } from '@/features/browser-extension/use-browser-status'
import { Link } from '@/lib/router'
import { formatTableDate } from '@/lib/table-date'
import type { OverviewStatus } from '@/state/queries'

const metrics = [
  { key: 'sessions', name: '我的会话', icon: MessageSquare },
  { key: 'active_agents', name: '近 7 日活跃智能体', icon: Activity },
  { key: 'agents', name: '可见智能体', icon: Boxes },
  { key: 'pending_approvals', name: '待处理审批', icon: ClipboardCheck },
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

export function OverviewPage({ data, canReadFiles }: { data: OverviewStatus; canReadFiles: boolean }) {
  const browser = useBrowserStatus()
  const { services, usage } = data
  const canUseAgent = data.metrics.sessions !== null
  const quickLinks = [
    ...(canUseAgent ? [{ id: 'chat', title: '开始对话' }, { id: 'automation', title: '自动化' }] : []),
    ...(canReadFiles ? [{ id: 'personal-files', title: '个人文件' }] : []),
    ...(services.knowledge ? [{ id: 'knowledge', title: '知识库' }] : []),
    { id: 'approvals', title: '审批治理' },
  ]
  const serviceRows = [
    ...(services.model_providers !== null ? [{ id: 'platform', label: '模型供应商', text: number.format(services.model_providers) + ' 家已配置 LLM' }] : []),
    ...(services.knowledge ? [{ id: 'knowledge', label: '知识库检索', text: 'BM25' }] : []),
    { id: 'connectors', label: '浏览器扩展', text: browser.isPending ? '正在检查' :
      browser.data ? (browser.data.taskWindows ? '已连接' : '待更新') : '未连接' },
  ]

  return <div className='grid min-w-0 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(17rem,1fr)]'>
    <div className='grid min-w-0 content-start gap-4'>
      <Panel title='运行概况'>
        <dl className='grid grid-cols-2 gap-4 sm:grid-cols-4'>
          {metrics.map(({ key, name, icon: Icon }) => {
            const value = data.metrics[key]
            if (value === null) return null
            return <div key={key} className='min-w-0 space-y-1'>
              <dt className='flex items-center gap-2 text-sm text-muted-foreground'><Icon aria-hidden='true' className='size-4 shrink-0' />{name}</dt>
              <dd className='text-2xl font-semibold tabular-nums'>{number.format(value)}</dd>
            </div>
          })}
        </dl>
      </Panel>
      {canUseAgent && <Panel title='最近运行'>
        {data.recent_runs.length ? <Table aria-label='最近运行记录'>
          <TableHeader><TableRow><TableHead>名称</TableHead><TableHead>类型</TableHead><TableHead>状态</TableHead><TableHead>时间</TableHead></TableRow></TableHeader>
          <TableBody>
            {data.recent_runs.map((run) => {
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
        </Table> : <TableEmptyState />}
      </Panel>}
      {usage && <Panel title='近 7 日对话上下文用量'>
        {usage.turns ? <>
          <dl className='grid grid-cols-2 gap-4 sm:grid-cols-3'>
            {([['输入 Token', usage.input_tokens], ['输出 Token', usage.output_tokens], ['已记录轮次', usage.turns]] as const).map(([label, value]) =>
              <div key={label} className='space-y-1'>
                <dt className='text-sm text-muted-foreground'>{label}</dt>
                <dd className='text-xl font-semibold tabular-nums'>{number.format(value)}</dd>
              </div>)}
          </dl>
          <p className='mt-3 text-xs text-muted-foreground'>每轮取最后一次上下文记录{usage.estimated_turns ? '，其中 ' + usage.estimated_turns + ' 轮含估算' : ''}。</p>
        </> : <TableEmptyState />}
      </Panel>}
    </div>
    <div className='grid min-w-0 content-start gap-4'>
      <Panel title='常用入口'>
        <div className='flex flex-wrap gap-2'>
          {quickLinks.map((entry) => <Button key={entry.id} asChild variant='outline' size='sm'>
            <Link to={'/' + entry.id}><ModuleIcon id={entry.id} className='size-4' />{entry.title}</Link>
          </Button>)}
        </div>
      </Panel>
      {Object.values(data.resources).some((value) => value !== null) && <Panel title='资源分布'>
        <dl className='divide-y text-sm'>
          {resources.map(({ key, name, path }) => {
            const value = data.resources[key]
            if (value === null) return null
            return <div key={key} className='flex items-center justify-between gap-2 py-2'>
              <dt><Link to={'/' + path} className='hover:underline'>{name}</Link></dt>
              <dd className='font-medium tabular-nums'>{number.format(value)}</dd>
            </div>
          })}
        </dl>
      </Panel>}
      <Panel title='服务接入'>
        <dl className='divide-y text-sm'>
          {serviceRows.map((row) => <div key={row.id} className='flex items-center justify-between gap-2 py-2'>
            <dt>{row.label}</dt>
            <dd><Link to={'/' + row.id} className='flex items-center gap-1 text-muted-foreground hover:text-foreground'>
              {row.text}<ArrowRight aria-hidden='true' className='size-3.5' />
            </Link></dd>
          </div>)}
          <div className='flex items-center justify-between gap-2 py-2'>
            <dt>对象存储</dt><dd className='text-muted-foreground'>{services.object_store ? '可用' : '暂不可用'}</dd>
          </div>
        </dl>
      </Panel>
    </div>
  </div>
}

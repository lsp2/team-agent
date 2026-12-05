import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardCheck, Ellipsis, Plus, RefreshCw } from 'lucide-react'
import { useDeferredValue, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { EmptyView } from '@/components/empty-view'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { chatApi } from '@/features/chat/api'
import { formatTableDate } from '@/lib/table-date'
import { get, key, write, type Direction, type Experience, type Job, type Page, type Provider, type Settings, type Usage } from './api'
import { ExperienceDialog, type Mutate, type Operation } from './experience-dialog'
import { Detail, DetailList } from './fields'
import { LearningDialog } from './learning-dialog'
import { SettingsPanel } from './settings'

type Props = { scope: string; canWrite: boolean; canShare: boolean; canConfigure: boolean
  canUpload: boolean; canReadFiles: boolean; canReadKnowledge: boolean }
type Tab = 'review' | 'learning' | 'library' | 'records' | 'settings'
const sections = { review: '待审核区', learning: '学习资料', library: '经验库', records: '学习记录', settings: '高级设置' }
const jobStatuses = {
  queued: { tone: 'neutral', name: '排队中' }, running: { tone: 'info', name: '学习中' },
  completed: { tone: 'success', name: '已完成' }, failed: { tone: 'danger', name: '失败' },
} as const
const statusFilters = {
  review: [['all', '全部状态'], ['pending', '待审核'], ['returned', '已退回'], ['rejected', '未通过']],
  library: [['all', '全部状态'], ['enabled', '已启用'], ['disabled', '已停用']],
} as const

export function EvolutionPage({ scope, canWrite, canShare, canConfigure, canUpload, canReadFiles, canReadKnowledge }: Props) {
  const client = useQueryClient()
  const root = [...key, scope]
  const [tab, setTab] = useState<Tab>('review')
  const [records, setRecords] = useState('usage')
  const [filter, setFilter] = useState('all')
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const [experienceFilter, setExperienceFilter] = useState('')
  const [operation, setOperation] = useState<Operation>()
  const [learning, setLearning] = useState(false)
  const [used, setUsed] = useState<Usage>()
  const q = useDeferredValue(search.trim())
  const expTab = tab === 'review' || tab === 'library'

  const agents = useQuery({ queryKey: ['chat', scope, 'agents'], queryFn: ({ signal }) => chatApi.agents(signal) })
  const directions = useQuery({
    queryKey: [...root, 'directions'], queryFn: ({ signal }) => get<{ items: Direction[] }>('/directions', signal),
  })
  const experience = useQuery({
    queryKey: [...root, 'experiences', tab, q, filter, status, offset],
    queryFn: ({ signal }) => get<Page<Experience>>('/experiences?' + new URLSearchParams({
      view: tab, q, scope: filter, status, offset: String(offset),
    }), signal),
    enabled: expTab,
    refetchInterval: tab === 'review' ? 6000 : false,
  })
  const jobs = useQuery({
    queryKey: [...root, 'learning', offset], queryFn: ({ signal }) => get<Page<Job>>('/learning?offset=' + offset, signal),
    enabled: tab === 'learning' || (tab === 'records' && records === 'jobs'),
    refetchInterval: (query) => query.state.data?.items.some((job) => job.status === 'queued' || job.status === 'running') ? 2500 : false,
  })
  const history = useQuery({
    queryKey: [...root, 'usage', offset, experienceFilter], queryFn: ({ signal }) => get<Page<Usage>>('/usage?' + new URLSearchParams({
      offset: String(offset), ...(experienceFilter ? { experience_id: experienceFilter } : {}),
    }), signal),
    enabled: tab === 'records' && records === 'usage',
  })
  const providers = useQuery({
    queryKey: [...root, 'models'], queryFn: ({ signal }) => get<{ items: Provider[] }>('/models', signal), enabled: tab === 'settings',
  })
  const config = useQuery({
    queryKey: [...root, 'settings'], queryFn: ({ signal }) => get<Settings>('/settings', signal), enabled: tab === 'settings',
  })
  const active = expTab ? experience : tab === 'settings' ? config : tab === 'records' && records === 'usage' ? history : jobs
  const queryError = active.error ?? (tab === 'settings' ? providers.error ?? directions.error : null)
  const mutation = useMutation({
    mutationFn: ({ path, body, method }: { path: string; body: unknown; method?: string }) => write(path, body, method),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  })
  const mutate: Mutate = async (path, body, label, method) => {
    try {
      await mutation.mutateAsync({ path, body, method })
      toast.success(label)
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作未完成，请重试')
      return false
    }
  }

  function changeTab(next: Tab) {
    setTab(next)
    setOffset(0)
    setFilter('all')
    setStatus('all')
    setSearch('')
    setExperienceFilter('')
  }

  const next = expTab ? experience.data?.next_offset : tab === 'records' && records === 'usage'
    ? history.data?.next_offset : jobs.data?.next_offset
  const agentList = agents.data?.items ?? []
  const agentNames = new Map(agentList.map((agent) => [agent.id, agent.name]))
  function openUsage(row: Experience) {
    changeTab('records')
    setRecords('usage')
    setExperienceFilter(row.id)
  }

  return <section className='space-y-4'>
    <h1 className='text-2xl font-semibold'>进化中心</h1>
    <div className='flex flex-wrap items-center justify-between gap-2'>
      <Tabs value={tab} onValueChange={(value) => changeTab(value as Tab)} aria-label='进化中心'>
        <TabsList>{Object.entries(sections).map(([id, label]) => <TabsTrigger key={id} value={id}>{label}</TabsTrigger>)}</TabsList>
      </Tabs>
      {canWrite && tab === 'review' && <Button onClick={() => setOperation({ type: 'correct' })}><Plus />记录人工纠正</Button>}
      {canWrite && tab === 'learning' && (canUpload || canReadFiles || canReadKnowledge) &&
        <Button onClick={() => setLearning(true)}><Plus />新建学习任务</Button>}
    </div>
    <div className='flex flex-wrap items-center gap-2'>
      {expTab && <>
        <Input className='w-56' value={search} type='search' aria-label='搜索经验名称' placeholder='搜索经验名称'
          onChange={(event) => { setSearch(event.target.value); setOffset(0) }} />
        <Filter label='可见性' value={filter} options={[['all', '全部范围'], ['private', '个人'], ['team', '团队']]}
          onChange={(value) => { setFilter(value); setOffset(0) }} />
        <Filter label='状态' value={status} options={statusFilters[tab]}
          onChange={(value) => { setStatus(value); setOffset(0) }} />
      </>}
      {tab === 'records' && <Filter label='记录类型' value={records} options={[['usage', '经验调用'], ['jobs', '学习任务']]}
        onChange={(value) => { setRecords(value); setOffset(0); setExperienceFilter('') }} />}
      {experienceFilter && <Button variant='outline' onClick={() => { setExperienceFilter(''); setOffset(0) }}>清除经验筛选</Button>}
      <Button variant='outline' size='icon' aria-label='刷新' title='刷新' disabled={active.isFetching}
        onClick={() => void client.invalidateQueries({ queryKey: root })}><RefreshCw /></Button>
    </div>
    {queryError ? <EmptyView text={queryError.message} />
      : active.isPending ? <Skeleton className='h-32 w-full' />
      : expTab ? <ExperienceTable rows={experience.data?.items ?? []} review={tab === 'review'} canWrite={canWrite}
        canShare={canShare} mutate={mutate} busy={mutation.isPending} open={setOperation} openUsage={openUsage} />
      : tab === 'settings' ? config.data && <SettingsPanel
        key={[config.data.provider_id, config.data.model, config.data.strategy].join(':')} config={config.data}
        providers={providers.data?.items ?? []} directions={directions.data?.items ?? []}
        canEdit={canConfigure && canWrite} busy={mutation.isPending} mutate={mutate} />
      : tab === 'records' && records === 'usage' ? <UsageTable rows={history.data?.items ?? []} open={setUsed} />
      : <JobsTable rows={jobs.data?.items ?? []} agentNames={agentNames} canWrite={canWrite} busy={mutation.isPending} mutate={mutate} />}
    {tab !== 'settings' && (offset > 0 || next !== undefined && next !== null) &&
      <div className='flex justify-end gap-2'>
        <Button variant='outline' onClick={() => setOffset(Math.max(0, offset - 30))} disabled={offset === 0}>上一页</Button>
        <Button variant='outline' onClick={() => setOffset(next ?? offset)} disabled={next == null}>下一页</Button>
      </div>}
    {operation && <ExperienceDialog operation={operation} agents={agentList}
      teamAgents={agentList.filter((agent) => agent.visibility === 'team')} directions={directions.data?.items ?? []}
      mutate={mutate} busy={mutation.isPending} close={() => setOperation(undefined)} />}
    {learning && <LearningDialog agents={agentList} directions={directions.data?.items ?? []} scope={scope}
      canUpload={canUpload} canReadFiles={canReadFiles} canReadKnowledge={canReadKnowledge}
      mutate={mutate} busy={mutation.isPending} close={() => setLearning(false)} />}
    {used && <Dialog open onOpenChange={(open) => { if (!open) setUsed(undefined) }}>
      <DialogContent className='sm:max-w-xl'>
        <DialogHeader><DialogTitle>{used.title} · v{used.version}</DialogTitle></DialogHeader>
        <ScrollArea viewportClassName='!h-auto max-h-[58vh] p-1.5'>
          <DetailList>
            <Detail label='输入摘要'>{used.input_summary}</Detail>
            <Detail label='实际注入内容'>{used.injected}</Detail>
            <Detail label='预算用量（估算）'>{used.budget_units}</Detail>
            <Detail label='运行标识'>{used.run_id}</Detail>
          </DetailList>
        </ScrollArea>
      </DialogContent>
    </Dialog>}
  </section>
}

function Filter({ label, value, options, onChange }: {
  label: string; value: string; options: readonly (readonly [string, string])[]; onChange: (value: string) => void
}) {
  return <Select value={value} onValueChange={onChange}>
    <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent>{options.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
  </Select>
}

function DataTable({ columns, children }: { columns: string[]; children: ReactNode }) {
  return <Table>
    <TableHeader><TableRow>{columns.map((name) => <TableHead key={name}>{name}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{children}</TableBody>
  </Table>
}

function ExperienceTable({ rows, review, canWrite, canShare, busy, mutate, open, openUsage }: {
  rows: Experience[]; review: boolean; canWrite: boolean; canShare: boolean; busy: boolean
  mutate: Mutate; open: (operation: Operation) => void; openUsage: (row: Experience) => void
}) {
  if (!rows.length) return <EmptyView text='暂无结果' />
  return <DataTable columns={['经验名称', '范围', '智能体', '来源', '状态', '更新时间', '操作']}>
    {rows.map((row) => {
      const reviewable = review && !row.decision && row.status !== 'rejected' && canWrite && row.editable
      return <TableRow key={row.id}>
        <TableCell><button className='text-left font-medium hover:underline'
          onClick={() => open({ type: 'detail', row: review ? { ...row, version: 0 } : row })}>{row.content.title}</button></TableCell>
        <TableCell><StatusBadge tone={row.scope === 'team' ? 'info' : 'neutral'}>{row.scope === 'team' ? '团队' : '个人'}</StatusBadge></TableCell>
        <TableCell>{row.agent_name || '智能体不可用'}</TableCell><TableCell>{row.source.name}</TableCell>
        <TableCell>{review ? <StatusBadge tone={row.status === 'rejected' ? 'danger' : 'warning'}>
          {row.status === 'rejected' ? '未通过' : row.decision ? '已退回' : '待审核'}</StatusBadge>
          : <div className='flex items-center gap-2'><Switch checked={row.enabled} disabled={!canWrite || !row.editable || busy}
            aria-label={'启用 ' + row.content.title} onCheckedChange={(enabled) => void mutate('/experiences/' + row.id,
              { enabled }, enabled ? '已启用经验' : '已停用经验', 'PATCH')} />
            <span className='text-xs text-muted-foreground'>v{row.version}</span></div>}</TableCell>
        <TableCell className='whitespace-nowrap'>{formatTableDate(row.updated_at)}</TableCell>
        <TableCell>
          <div className='flex items-center gap-1.5'>
            {reviewable && <Button variant='outline' size='icon' aria-label='审核经验'
              onClick={() => open({ type: 'review', row })}><ClipboardCheck /></Button>}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant='outline' size='icon' aria-label='更多操作'><Ellipsis /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align='end'>
                <DropdownMenuItem onSelect={() => open({ type: 'detail', row: review ? { ...row, version: 0 } : row })}>查看详情</DropdownMenuItem>
                {canWrite && (review ? Boolean(row.decision) && (row.editable || canShare) : row.editable && !row.pending_revision) &&
                  <DropdownMenuItem onSelect={() => open({ type: 'revise', row })}>{review ? '编辑并重新提交' : '提交新版本'}</DropdownMenuItem>}
                {!review && canWrite && canShare && row.scope === 'private' &&
                  <DropdownMenuItem onSelect={() => open({ type: 'release', row })}>发布团队版</DropdownMenuItem>}
                {!review && <DropdownMenuItem onSelect={() => openUsage(row)}>查看调用记录</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </TableCell>
      </TableRow>
    })}
  </DataTable>
}

function JobsTable({ rows, agentNames, canWrite, busy, mutate }: {
  rows: Job[]; agentNames: Map<string, string>; canWrite: boolean; busy: boolean; mutate: Mutate
}) {
  if (!rows.length) return <EmptyView text='暂无结果' />
  return <DataTable columns={['学习资料', '智能体', '状态', '候选数', '创建时间', '操作']}>
    {rows.map((row) => <TableRow key={row.id}>
      <TableCell className='max-w-64 truncate' title={row.source}>{row.source}</TableCell>
      <TableCell>{agentNames.get(row.agent_id) || '智能体不可用'}</TableCell>
      <TableCell><StatusBadge tone={jobStatuses[row.status].tone}>{jobStatuses[row.status].name}</StatusBadge>
        {row.error && <div className='mt-1 max-w-64 whitespace-normal text-xs text-muted-foreground'>{row.error}</div>}</TableCell>
      <TableCell>{row.candidate_count}</TableCell><TableCell>{formatTableDate(row.created_at)}</TableCell>
      <TableCell>{canWrite && row.status === 'failed' && <Button size='sm' variant='outline' disabled={busy}
        onClick={() => void mutate('/learning/' + row.id + '/retry', {}, '已重新加入学习队列')}>重试</Button>}</TableCell>
    </TableRow>)}
  </DataTable>
}

function UsageTable({ rows, open }: { rows: Usage[]; open: (row: Usage) => void }) {
  if (!rows.length) return <EmptyView text='暂无结果' />
  return <DataTable columns={['经验', '范围', '智能体', '类型', '调用时间', '操作']}>
    {rows.map((row) => <TableRow key={row.id}>
      <TableCell>{row.title} · v{row.version}</TableCell><TableCell>{row.scope === 'team' ? '团队' : '个人'}</TableCell>
      <TableCell>{row.agent_name}</TableCell><TableCell>{row.kind === 'chat' ? '对话' : '自动化'}</TableCell>
      <TableCell>{formatTableDate(row.created_at)}</TableCell>
      <TableCell><Button variant='outline' size='sm' onClick={() => open(row)}>查看输入</Button></TableCell>
    </TableRow>)}
  </DataTable>
}

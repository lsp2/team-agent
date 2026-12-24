import { TablePagination, TABLE_PAGE_SIZE } from '@/components/table-pagination'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useDeferredValue, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { StatusBadge } from '@/components/status-badge'
import { TableEmptyState } from '@/components/table-empty-state'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { TableRowActions } from '@/components/table-row-actions'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { messengerApi } from '@/features/messenger/api'
import { ScopeBadge } from '@/components/scope-badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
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
  review: { pending: '待审核', returned: '已退回', rejected: '未通过' },
  library: { enabled: '已启用', disabled: '已停用' },
} as const

export function EvolutionPage({ scope, canWrite, canShare, canConfigure, canUpload, canReadFiles, canReadKnowledge }: Props) {
  const client = useQueryClient()
  const root = [...key, scope]
  const [tab, setTab] = useState<Tab>('review')
  const [records, setRecords] = useState('usage')
  const [filter, setFilter] = useState('all')
  const [agentFilter, setAgentFilter] = useState('all')
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [pageSize, setPageSize] = useState<number>(TABLE_PAGE_SIZE)
  const [offset, setOffset] = useState(0)
  const [experienceFilter, setExperienceFilter] = useState('')
  const [operation, setOperation] = useState<Operation>()
  const [learning, setLearning] = useState(false)
  const [used, setUsed] = useState<Usage>()
  const [deleting, setDeleting] = useState<Experience>()
  const [selection, setSelection] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] })
  const [batchRemoving, setBatchRemoving] = useState<string[]>()
  const q = useDeferredValue(search.trim())
  const expTab = tab === 'review' || tab === 'library'

  const agents = useQuery({ queryKey: ['chat', scope, 'agents'], queryFn: ({ signal }) => chatApi.agents(signal) })
  const groups = useQuery({queryKey: ['evolution', scope, 'group-agents'], queryFn: ({signal}) => messengerApi.groupedAgents(signal)})
  const directions = useQuery({
    queryKey: [...root, 'directions'], queryFn: ({ signal }) => get<{ items: Direction[] }>('/directions', signal),
  })
  const experience = useQuery({
    queryKey: [...root, 'experiences', tab, q, filter, status, agentFilter, offset, pageSize],
    queryFn: ({ signal }) => get<Page<Experience>>('/experiences?' + new URLSearchParams({
      ...(tab === 'library' && agentFilter !== 'all' ? { agent_id: agentFilter } : {}),
      view: tab, q, scope: filter, status, offset: String(offset), limit: String(pageSize),
    }), signal),
    enabled: expTab,
    refetchInterval: tab === 'review' ? 6000 : false,
  })
  const selectionKey = JSON.stringify([scope, tab, q, filter, status, offset, pageSize])
  const selectable = (experience.data?.items ?? []).filter(row => row.editable).map(row => row.id)
  const selected = tab === 'review' && canWrite && selection.key === selectionKey
    ? selection.ids.filter(id => selectable.includes(id)) : []
  function setSelected(ids: string[]) {
    setSelection({ key: selectionKey, ids })
  }
  const jobs = useQuery({
    queryKey: [...root, 'learning', offset, pageSize], queryFn: ({ signal }) => get<Page<Job>>('/learning?' + new URLSearchParams({ offset: String(offset), limit: String(pageSize) }), signal),
    enabled: tab === 'learning' || (tab === 'records' && records === 'jobs'),
    refetchInterval: (query) => query.state.data?.items.some((job) => job.status === 'queued' || job.status === 'running') ? 2500 : false,
  })
  const history = useQuery({
    queryKey: [...root, 'usage', offset, experienceFilter, pageSize], queryFn: ({ signal }) => get<Page<Usage>>('/usage?' + new URLSearchParams({
      offset: String(offset), limit: String(pageSize), ...(experienceFilter ? { experience_id: experienceFilter } : {}),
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
    setAgentFilter('all')
    setStatus('all')
    setSearch('')
    setExperienceFilter('')
  }

  const next = expTab ? experience.data?.next_offset : tab === 'records' && records === 'usage'
    ? history.data?.next_offset : jobs.data?.next_offset
  const agentList = agents.data?.items ?? []
  const groupAgents = (groups.data?.groups ?? []).flatMap(group => group.items.map(agent => ({id: agent.id, name: group.name + ' · ' + agent.name, visibility: 'group' as const})))
  const allAgents = [...agentList, ...groupAgents]
  const agentNames = new Map(allAgents.map((agent) => [agent.id, agent.name]))
  const agentVisibilities = new Map<string, 'private' | 'team' | 'group'>(allAgents.map((agent) => [agent.id, agent.visibility]))
  function openUsage(row: Experience) {
    changeTab('records')
    setRecords('usage')
    setExperienceFilter(row.id)
  }

  return <section className='flex min-w-0 flex-col gap-4'>
    <div className='flex flex-wrap items-center justify-between gap-3'>
      <Tabs value={tab} onValueChange={(value) => changeTab(value as Tab)} className='min-w-0'>
        <ScrollArea orientation='horizontal' className='-m-1.5 min-w-0' viewportClassName='p-1.5'>
          <TabsList aria-label='进化中心视图'>
            {Object.entries(sections).map(([id, label]) => <TabsTrigger key={id} value={id}>{label}</TabsTrigger>)}
          </TabsList>
        </ScrollArea>
      </Tabs>
    </div>
    <div className='flex flex-wrap items-center gap-2'>
      {expTab && <>
        <Input className='h-8 w-44' value={search} type='search' aria-label='搜索经验名称' placeholder='搜索经验名称'
          onChange={(event) => { setSearch(event.target.value); setOffset(0) }} />
        <TableFilter label='按可见性筛选' allLabel='全部可见性' value={filter} options={{ private: '个人', team: '平台', group: '群聊' }}
          onChange={(value) => { setFilter(value); setOffset(0) }} />
        {tab === 'library' && <TableFilter label='按智能体筛选' allLabel='全部智能体' value={agentFilter}
          options={Object.fromEntries(agentNames)} onChange={value => { setAgentFilter(value); setOffset(0) }} />}
        <TableFilter label='按状态筛选' allLabel='全部状态' value={status} options={statusFilters[tab]}
          onChange={(value) => { setStatus(value); setOffset(0) }} />
      </>}
      {tab === 'records' && <Filter label='记录类型' value={records} options={[['usage', '经验调用'], ['jobs', '学习任务']]}
        onChange={(value) => { setRecords(value); setOffset(0); setExperienceFilter('') }} />}
      {experienceFilter && <Button size='sm' variant='outline' onClick={() => { setExperienceFilter(''); setOffset(0) }}>清除经验筛选</Button>}
      <TableRefresh busy={active.isFetching} refresh={() => void client.invalidateQueries({ queryKey: root })} />
      {canWrite && tab === 'review' && selected.length > 0 && <Button size='sm' variant='destructive'
        disabled={mutation.isPending} onClick={() => setBatchRemoving(selected)}><Trash2 />删除（{selected.length}）</Button>}
      {canWrite && tab === 'review' && <Button size='sm' className='ms-auto' onClick={() => setOperation({ type: 'correct' })}><Plus />记录人工纠正</Button>}
      {canWrite && tab === 'learning' && (canUpload || canReadFiles || canReadKnowledge) &&
        <Button size='sm' className='ms-auto' onClick={() => setLearning(true)}><Plus />新建学习任务</Button>}
    </div>
    {queryError ? <Alert variant='destructive'>
        <AlertDescription className='flex flex-wrap items-center gap-3'>
          {queryError.message}
          <Button variant='outline' size='sm' onClick={() => void client.invalidateQueries({ queryKey: root })}>重新加载</Button>
        </AlertDescription>
      </Alert>
      : active.isPending ? <Skeleton className='h-32 w-full' />
      : expTab ? <ExperienceTable rows={experience.data?.items ?? []} review={tab === 'review'} canWrite={canWrite}
        canShare={canShare} mutate={mutate} busy={mutation.isPending} open={setOperation} openUsage={openUsage} onDelete={setDeleting} selected={selected} onSelect={setSelected} />
      : tab === 'settings' ? config.data && <SettingsPanel scope={scope}
        key={[config.data.provider_id, config.data.model, config.data.strategy].join(':')} config={config.data}
        providers={providers.data?.items ?? []}
        canEdit={canConfigure && canWrite} busy={mutation.isPending} mutate={mutate} />
      : tab === 'records' && records === 'usage' ? <UsageTable rows={history.data?.items ?? []} open={setUsed} />
      : <JobsTable rows={jobs.data?.items ?? []} agentNames={agentNames} canWrite={canWrite} busy={mutation.isPending} mutate={mutate} />}
    {tab !== 'settings' && <TablePagination page={offset / pageSize} pageSize={pageSize}
      onPageSizeChange={(size) => { setPageSize(size); setOffset(0) }} hasNext={next != null} pending={active.isFetching}
      onPageChange={page => setOffset(page * pageSize)} />}
    {operation && <ExperienceDialog operation={operation} agents={allAgents} agentVisibilities={agentVisibilities}
      teamAgents={agentList.filter((agent) => agent.visibility === 'team')} directions={directions.data?.items ?? []}
      mutate={mutate} busy={mutation.isPending} close={() => setOperation(undefined)} />}
    {batchRemoving && <DeleteConfirmation title='删除待审核经验' name={batchRemoving.length + ' 条经验'}
      consequence='已发布经验仅删除待审核版本。' close={() => setBatchRemoving(undefined)} remove={async () => {
        await mutation.mutateAsync({path: '/experiences/review/batch-delete', body: {ids: batchRemoving}})
        setSelected([])
        if (offset > 0 && batchRemoving.length === experience.data?.items.length) setOffset(Math.max(0, offset - pageSize))
        toast.success('已删除所选待审核经验')
      }} />}
    {deleting && <DeleteConfirmation title='删除经验' name={deleting.content.title} consequence='经验及其历史版本将一并删除。' close={() => setDeleting(undefined)} remove={async () => {
      await mutation.mutateAsync({path: '/experiences/' + deleting.id, body: {}, method: 'DELETE'}); toast.success('已删除经验')
    }} />}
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
    <SelectTrigger size='sm' aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent>{options.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
  </Select>
}

function DataTable({ label, columns, children, leading }: { label: string; columns: string[]; children: ReactNode; leading?: ReactNode }) {
  return <Table aria-label={label}>
    <TableHeader><TableRow>{leading && <TableHead className='w-10'>{leading}</TableHead>}{columns.map((name) => <TableHead key={name} className={name === '操作' ? 'text-right' : undefined}>{name}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{children}</TableBody>
  </Table>
}

function ExperienceTable({ rows, review, canWrite, canShare, busy, mutate, open, openUsage, onDelete, selected, onSelect }: {
  rows: Experience[]; review: boolean; canWrite: boolean; canShare: boolean; busy: boolean
  mutate: Mutate; open: (operation: Operation) => void; openUsage: (row: Experience) => void; onDelete: (row: Experience) => void; selected: string[]; onSelect: (ids: string[]) => void
}) {
  if (!rows.length) return <TableEmptyState />
  const selectable = review && canWrite ? rows.filter(row => row.editable).map(row => row.id) : []
  const showSelection = review && canWrite
  const allSelected = selectable.length > 0 && selectable.every(id => selected.includes(id))
  return <DataTable label={review ? '待审核经验' : '经验库'}
    leading={showSelection ? <Checkbox aria-label='选择本页待审核经验' checked={allSelected ? true : selected.length ? 'indeterminate' : false}
      disabled={!selectable.length || busy} onCheckedChange={checked => onSelect(checked === true ? selectable : [])} /> : undefined}
    columns={['经验名称', '可见性', '智能体', '来源', '状态', '更新时间', '操作']}>
    {rows.map((row) => {
      const reviewable = review && !row.decision && row.status !== 'rejected' && canWrite && row.editable
      const detail = () => open({ type: 'detail', row: review ? { ...row, version: 0 } : row })
      const actions = [
        ...(reviewable ? [{ label: '查看详情', run: detail }] : []),
        ...(canWrite && (review ? Boolean(row.decision) && (row.editable || canShare) : row.editable && !row.pending_revision)
          ? [{ label: review ? '编辑并重新提交' : '提交新版本', run: () => open({ type: 'revise', row }) }] : []),
        ...(!review && canWrite && canShare && row.scope === 'private'
          ? [{ label: '发布平台版', run: () => open({ type: 'release', row }) }] : []),
        ...(!review ? [{ label: '查看调用记录', run: () => openUsage(row) }] : []),
        ...(!review && canWrite && row.editable ? [{ label: '删除', variant: 'destructive' as const, run: () => onDelete(row) }] : []),
      ]
      return <TableRow key={row.id} data-state={showSelection && selected.includes(row.id) ? 'selected' : undefined}>
        {showSelection && <TableCell><Checkbox aria-label={'选择 ' + row.content.title} checked={selected.includes(row.id)}
          disabled={!row.editable || busy} onCheckedChange={checked => onSelect(checked === true
            ? [...selected, row.id] : selected.filter(id => id !== row.id))} /></TableCell>}
        <TableCell className='min-w-36 max-w-md'><span className='block break-words font-medium'>{row.content.title}</span></TableCell>
        <TableCell className='whitespace-nowrap'><ScopeBadge scope={row.scope} /></TableCell>
        <TableCell>{row.agent_name || '智能体不可用'}</TableCell><TableCell>{row.source.name}</TableCell>
        <TableCell>{review ? <StatusBadge tone={row.status === 'rejected' ? 'danger' : 'warning'}>
          {row.status === 'rejected' ? '未通过' : row.decision ? '已退回' : '待审核'}</StatusBadge>
          : <div className='flex items-center gap-2'><Switch checked={row.enabled} disabled={!canWrite || !row.editable || busy}
            aria-label={'启用 ' + row.content.title} onCheckedChange={(enabled) => void mutate('/experiences/' + row.id,
              { enabled }, enabled ? '已启用经验' : '已停用经验', 'PATCH')} />
            <span className='text-xs text-muted-foreground'>v{row.version}</span></div>}</TableCell>
        <TableCell className='whitespace-nowrap tabular-nums'><time dateTime={row.updated_at}>{formatTableDate(row.updated_at)}</time></TableCell>
        <TableCell><TableRowActions name={row.content.title} configureLabel={reviewable ? '审核经验' : '查看详情'}
          configure={review ? (reviewable ? () => open({ type: 'review', row }) : detail) : undefined} actions={actions} /></TableCell>
      </TableRow>
    })}
  </DataTable>
}

function JobsTable({ rows, agentNames, canWrite, busy, mutate }: {
  rows: Job[]; agentNames: Map<string, string>; canWrite: boolean; busy: boolean; mutate: Mutate
}) {
  if (!rows.length) return <TableEmptyState />
  return <DataTable label='学习任务' columns={['学习资料', '智能体', '状态', '候选数', '创建时间', '操作']}>
    {rows.map((row) => <TableRow key={row.id}>
      <TableCell className='max-w-64 truncate' title={row.source}>{row.source}</TableCell>
      <TableCell>{agentNames.get(row.agent_id) || '智能体不可用'}</TableCell>
      <TableCell><StatusBadge tone={jobStatuses[row.status].tone}>{jobStatuses[row.status].name}</StatusBadge>
        {row.error && <div className='mt-1 max-w-64 whitespace-normal text-xs text-muted-foreground'>{row.error}</div>}</TableCell>
      <TableCell className='tabular-nums'>{row.candidate_count}</TableCell>
      <TableCell className='whitespace-nowrap tabular-nums'><time dateTime={row.created_at}>{formatTableDate(row.created_at)}</time></TableCell>
      <TableCell className='text-right'>{canWrite && row.status === 'failed' && <Button size='sm' variant='outline' disabled={busy}
        onClick={() => void mutate('/learning/' + row.id + '/retry', {}, '已重新加入学习队列')}>重试</Button>}</TableCell>
    </TableRow>)}
  </DataTable>
}

function UsageTable({ rows, open }: { rows: Usage[]; open: (row: Usage) => void }) {
  if (!rows.length) return <TableEmptyState />
  return <DataTable label='经验调用' columns={['经验', '可见性', '智能体', '类型', '调用时间', '操作']}>
    {rows.map((row) => <TableRow key={row.id}>
      <TableCell>{row.title} · v{row.version}</TableCell><TableCell><ScopeBadge scope={row.scope} /></TableCell>
      <TableCell>{row.agent_name}</TableCell><TableCell>{row.kind === 'chat' ? '对话' : row.kind === 'group' ? '群聊' : '自动化'}</TableCell>
      <TableCell className='whitespace-nowrap tabular-nums'><time dateTime={row.created_at}>{formatTableDate(row.created_at)}</time></TableCell>
      <TableCell className='text-right'><Button variant='outline' size='sm' aria-label={'查看输入 ' + row.title} onClick={() => open(row)}>查看输入</Button></TableCell>
    </TableRow>)}
  </DataTable>
}

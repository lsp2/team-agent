import type { GroupQuestion } from './api'
import { Fragment, lazy, Suspense, useEffect, useId, useRef, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Bot, Ellipsis, Folder, FolderPlus, Inbox, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { TableEmptyRow } from '@/components/table-empty-row'
import { TableLoadingRow } from '@/components/table-loading-row'
import { Badge } from '@/components/ui/badge'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { LoadingIndicator } from '@/components/loading-indicator'
import { Card } from '@/components/ui/card'
import { AgentCardFrame } from '@/features/agents/agent-card-frame'
import { AgentEditor } from '@/features/agents/editor'
import { AgentRequestError, type AgentInput } from '@/features/agents/api'
import type { Resource } from '@/features/agents/resource-picker'
import { CardGrid } from '@/components/card-grid'
import { TableRefresh } from '@/components/table-filter'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Item, ItemContent, ItemTitle, ItemDescription } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SharePicker, SaveFileDialog, useDebouncedSearch } from './dialogs'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import type { KeyboardEvent, ReactNode } from 'react'
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { MessengerFilePreview } from './file-preview-dialog'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { FileTypeIcon } from '@/components/file-type-icon'
import { formatTableDate } from '@/lib/table-date'
import { createRequestId } from '@/features/uploads/upload-api'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import type { Folder as FolderEntry } from './api'
import { SkillCard } from '@/features/skills/skill-card'
import type { LoadSkillAgents, Skill, SkillSummary } from '@/features/skills/api'
import { Progress } from '@/components/ui/progress'
import type { BoardStep } from '@/features/collaboration/api'
import { RunTrace } from '@/features/chat/run-trace'
import type { RunStep } from '@/features/chat/api'
import { EmptyView } from '@/components/empty-view'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'

const RelationshipGraph = lazy(() => import('@/features/collaboration/relations').then(module => ({default: module.RelationshipGraph})))

type Named = { id: string; name: string; description?: string }
export type GroupAgent = Named & { tags?: string[]; version?: number; provider_id?: string; profile?: string; tools?: string[]; knowledge_bases?: string[]; mcp?: string[]; memory_enabled?: boolean }
type CollaborationNode = { id: string; parent_id?: string | null; dependency_id?: string | null; agent_id: string; agent_name: string; title: string; instruction: string; status: string; answer?: string; error?: string; phase?: string; plan_index?: number }
type TaskSummary = {
  id: string; phase?: string; parent_id?: string | null; root_id: string; agent_id: string; agent_name: string; initiator_name: string
  title: string; status: string; created_at: string; started_at?: string | null; finished_at?: string | null; can_stop: boolean
}
type Task = TaskSummary & { instruction: string; reply?: GroupQuestion; question?: string; waiting_until?: string; collaboration?: CollaborationNode[]; answer?: string; error?: string; trace?: RunStep[] }
type AgentTasks = { id: string; name: string; tasks: TaskSummary[] }
type TaskHistory = { items: TaskSummary[]; next_offset: number | null }

type GroupFile = { id: string; name: string; kind: 'file' | 'folder'; size: number | null; parent_id?: string; content_type: string | null; updated_at: string }

function path(id: string) { return '/api/v1/messenger/groups/' + encodeURIComponent(id.replace(/^group:/, '')) }
async function request<T>(id: string, suffix: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path(id) + suffix, { credentials: 'same-origin', method, headers: { Accept: 'application/json', ...(body ? {'Content-Type': 'application/json'} : {}) }, ...(body ? {body: JSON.stringify(body)} : {}) })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new AgentRequestError(response.status, typeof error.detail === 'string' ? error.detail : '请求失败')
  }
  return response.status === 204 ? undefined as T : response.json()
}
function refreshGroupAgents(client: QueryClient) {
  for (const key of ['messenger-group', 'platform-providers']) {
    void client.invalidateQueries({queryKey: [key]})
  }
}

export function useGroupAgents(id: string, enabled = true) {
  return useQuery({queryKey: ['messenger-group', id, 'agents'], queryFn: () => request<{items: GroupAgent[]; can_manage: boolean}>(id, '/agents'), enabled, staleTime: 1000})
}
function GroupAgentEditor({ groupId, agent, scope, tagOptions, close }: {groupId: string; agent?: GroupAgent; scope: string; tagOptions: string[]; close: () => void}) {
  const client = useQueryClient()
  const formId = useId()
  const [generation, setGeneration] = useState(0)
  const detail = useQuery({
    queryKey: ['messenger-group', groupId, 'agent', agent?.id],
    queryFn: () => request<GroupAgent>(groupId, '/agents/' + agent?.id),
    enabled: !!agent, gcTime: 0, refetchOnWindowFocus: false,
  })
  const current = detail.data
  const mutation = useMutation({
    mutationFn: (input: AgentInput) => request(groupId, '/agents/' + (agent?.id ?? 'new'), 'PUT', {
      name: input.name, description: input.description, tags: input.tags, profile: input.profiles.agents,
      memory_enabled: input.model.long_term_memory, provider_id: input.model.provider_id, tools: input.capabilities.tools,
      mcp: input.capabilities.mcp, knowledge_bases: input.capabilities.knowledge_bases, version: current?.version,
    }),
    onSuccess: () => { refreshGroupAgents(client); toast.success('已保存'); close() },
  })
  async function reload() {
    mutation.reset()
    await detail.refetch()
    setGeneration(value => value + 1)
  }
  const model = current ? {
    provider_id: current.provider_id, provider: '', name: '', url: null, multimodal: false,
    long_term_memory: !!current.memory_enabled, api_key_configured: false,
  } : undefined
  const editorDetail = current && model ? {
    name: current.name, description: current.description ?? '', visibility: 'private' as const,
    runtime: 'agent' as const, status: 'published' as const, tags: current.tags ?? [], model,
    capabilities: { tools: current.tools ?? [], mcp: current.mcp ?? [], knowledge_bases: current.knowledge_bases ?? [], skills: [] },
    profiles: { agents: current.profile ?? '' },
  } : undefined
  return <Sheet open onOpenChange={open => {if (!open && !mutation.isPending) close()}}>
    <SheetContent side='right' showCloseButton={!mutation.isPending} className='w-full gap-0 overflow-hidden sm:max-w-3xl'>
      <SheetHeader className='shrink-0 border-b pe-12'><SheetTitle>{agent ? '配置详情' : '新建智能体'}</SheetTitle><SheetDescription>配置模型、能力和运行参数。</SheetDescription></SheetHeader>
      {agent && detail.isPending && <LoadingIndicator label='正在加载详情' />}
      {agent && detail.isError && <div className='p-4'><Button variant='outline' size='sm' onClick={() => void reload()}>重新加载</Button></div>}
      {(!agent || editorDetail) && <AgentEditor key={generation} scope={scope} detail={editorDetail} tagOptions={tagOptions} requireProvider
        groupLibraries={{key: ['messenger-group', groupId, 'libraries', agent?.id ?? 'new'],
          load: () => request<{items: Resource[]}>(groupId, '/libraries?' + new URLSearchParams({agent_id: agent?.id ?? ''}))}}
        formId={formId} submitLabel='保存' busy={mutation.isPending} error={mutation.error}
        onCancel={close} onReload={() => void reload()} onSave={input => mutation.mutate(input)} />}
    </SheetContent>
  </Sheet>
}

export function GroupAgentPicker({ agents, selected, onSelect, open, onOpenChange, query, children }: {
  agents: GroupAgent[]; selected: string[]; onSelect: (ids: string[]) => void
  open: boolean; onOpenChange: (open: boolean) => void; query: string; children: ReactNode
}) {
  const anchorId = useId()
  const [highlight, setHighlight] = useState<{query: string; id: string}>({query: '', id: ''})
  const listRef = useRef<HTMLDivElement>(null)
  const term = query.trim().toLowerCase()
  const rows = agents.filter(agent => selected.includes(agent.id) || agent.name.toLowerCase().includes(term))
  const options = rows.filter(agent => selected.includes(agent.id) || selected.length < 8)
  const first = options.find(agent => agent.name.toLowerCase().includes(term)) ?? options[0]
  const active = highlight.query === term && options.some(agent => agent.id === highlight.id) ? highlight.id : first?.id ?? ''

  useEffect(() => {
    if (!open) setHighlight({query: '', id: ''})
  }, [open])
  useEffect(() => {
    if (open && active) listRef.current?.querySelector('[data-slot=command-item][data-selected=true]')?.scrollIntoView({block: 'nearest'})
  }, [open, active])

  function toggle(id: string) {
    if (selected.includes(id)) onSelect(selected.filter(item => item !== id))
    else if (selected.length < 8) onSelect([...selected, id])
  }

  // The search text belongs to the message input, so keep its focus while navigating the command list.
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!open || !(event.target instanceof HTMLTextAreaElement) || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      if (!options.length) return
      const position = options.findIndex(agent => agent.id === active)
      const next = (position + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
      setHighlight({query: term, id: options[next].id})
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      if (active) toggle(active)
    }
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild><div id={anchorId} onKeyDownCapture={navigate}>{children}</div></PopoverAnchor>
      <PopoverContent side='top' align='start' className='w-64 p-0' aria-label='召唤智能体'
        onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => {
          if (event.target instanceof Node && document.getElementById(anchorId)?.contains(event.target)) event.preventDefault()
        }}>
        <Command shouldFilter={false} value={active} onValueChange={id => setHighlight({query: term, id})} loop label='召唤智能体'>
          <CommandList ref={listRef}>
            <CommandGroup heading='召唤智能体'>
              {rows.map(agent => {
                const checked = selected.includes(agent.id)
                return <CommandItem key={agent.id} value={agent.id} disabled={!checked && selected.length >= 8}
                  showIndicator={false} className='cursor-pointer' aria-label={agent.name + (checked ? '，已选中' : '，未选中')}
                  onSelect={() => toggle(agent.id)} onMouseDown={event => event.preventDefault()}>
                  <Checkbox checked={checked} tabIndex={-1} aria-hidden='true' className='pointer-events-none [&_svg]:!text-current' />
                  <span className='min-w-0 truncate' title={agent.name}>{agent.name}</span>
                </CommandItem>
              })}
              {!rows.length && <CommandEmpty className='py-0'><TaskQueueEmpty label='暂无智能体' /></CommandEmpty>}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

export function GroupAgentsSection({scope}: {scope: string}) {
  const client = useQueryClient()
  const groups = useQuery({queryKey: ['messenger-group', 'groups', scope], queryFn: () => request<{groups: {id: string; name: string; can_manage: boolean; items: GroupAgent[]}[]}>('', 'agents')})
  const [search, setSearch] = useState('')
  const [editor, setEditor] = useState<{groupId: string; agent?: GroupAgent} | null>(null)
  const [remove, setRemove] = useState<{groupId: string; agent: GroupAgent} | null>(null)
  const copying = useMutation({
    mutationFn: ({groupId, agentId, targetGroupId}: {groupId: string; agentId: string; targetGroupId: string}) =>
      request<{agent: GroupAgent; removed_knowledge: number}>(groupId, '/agents/' + agentId + '/copy', 'POST', {target_group_id: targetGroupId}),
    onSuccess: data => {
      refreshGroupAgents(client)
      setSearch('')
      toast.success('已创建' + data.agent.name, {description: data.removed_knowledge ? '已移除 ' + data.removed_knowledge + ' 个不可用的知识库绑定' : undefined})
    },
    onError: error => toast.error(error.message),
  })
  const deletion = useMutation({mutationFn: () => request(remove!.groupId, '/agents/' + remove!.agent.id, 'DELETE'),
    onSuccess: () => {setRemove(null); refreshGroupAgents(client); toast.success('已删除')}, onError: e => toast.error(e.message)})
  return <>
    <div className='flex items-center gap-2'><Input className='h-8 w-44' value={search} onChange={e => setSearch(e.target.value)} placeholder='搜索名称' /><TableRefresh busy={groups.isFetching} refresh={() => void groups.refetch()} /></div>
    {groups.data?.groups.map(group => {
      const term = search.trim().toLowerCase()
      const rows = group.items.filter(agent => !term || agent.name.toLowerCase().includes(term) || group.name.toLowerCase().includes(term))
      if (term && !rows.length && !group.name.toLowerCase().includes(term)) return null
      return <section key={group.id} className='flex flex-col gap-3'>
        <div className='flex items-center justify-between gap-2 border-b pb-2'><h2 className='font-medium'>{group.name}</h2>{group.can_manage && <div className='flex gap-2'><Button size='sm' onClick={() => setEditor({groupId: group.id})}><Plus />新建智能体</Button></div>}</div>
        {rows.length ? <CardGrid label={group.name}>{rows.map(agent => <AgentCardFrame key={agent.id}
          icon={Bot} interactive={group.can_manage} description={agent.description} tags={agent.tags}
          heading={<span className='block truncate' title={agent.name}>{agent.name}</span>}
          onClick={event => {if (group.can_manage && !(event.target as HTMLElement).closest('button,[role=menuitem]')) setEditor({groupId: group.id, agent})}}
          menu={group.can_manage && <DropdownMenu><DropdownMenuTrigger asChild><Button size='icon-sm' variant='ghost' title='更多'><Ellipsis /></Button></DropdownMenuTrigger><DropdownMenuContent align='end'><DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={copying.isPending}>复制</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>{groups.data?.groups.filter(target => target.can_manage).map(target => <DropdownMenuItem key={target.id} onSelect={() => copying.mutate({groupId: group.id, agentId: agent.id, targetGroupId: target.id})}>{target.name}</DropdownMenuItem>)}</DropdownMenuSubContent>
          </DropdownMenuSub><DropdownMenuItem variant='destructive'  onSelect={() => setRemove({groupId: group.id, agent})}>删除</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}
        />)}</CardGrid> : <EmptyView text='暂无结果' />}
      </section>
    })}
    {groups.isPending && <LoadingIndicator label='正在加载群智能体' />}
    {!groups.isPending && !groups.data?.groups.length && <EmptyView text='暂无结果' />}
    {editor && <GroupAgentEditor groupId={editor.groupId} agent={editor.agent} scope={scope} tagOptions={(groups.data?.groups.find(group => group.id === editor.groupId)?.items ?? []).flatMap(agent => agent.tags ?? [])} close={() => setEditor(null)} />}
    <AlertDialog open={!!remove} onOpenChange={open => {if (!open) setRemove(null)}}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除{remove?.agent.name}？</AlertDialogTitle><AlertDialogDescription>该智能体的长期记忆也会一并删除。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={() => deletion.mutate()}>删除</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>
}

export function GroupSkillManagement({ groupId, scope, close }: { groupId: string; scope: string; close: () => void }) {
  const client = useQueryClient()
  const agents = useGroupAgents(groupId)
  const canManage = !!agents.data?.can_manage
  const [hub, setHub] = useState(false)
  const [search, setSearch] = useState('')
  const [remove, setRemove] = useState<SkillSummary | null>(null)
  const term = useDebouncedSearch(search.trim())
  const paging = useServerTablePage(JSON.stringify([hub, term]))
  const skills = useQuery({
    queryKey: ['messenger-group', groupId, 'skills', hub, term, paging.offset, paging.pageSize],
    queryFn: () => request<{items: SkillSummary[]; total: number}>(groupId, '/skills?' + new URLSearchParams({
      hub: String(hub), q: term, offset: String(paging.offset), limit: String(paging.pageSize),
    })),
    enabled: !hub || canManage,
  })
  const change = useMutation({
    mutationFn: ({id, method}: {id: string; method: 'POST' | 'DELETE'}) => request(groupId, '/skills/' + id, method),
    onSuccess: (_, variables) => {
      setRemove(null)
      void client.invalidateQueries({queryKey: ['messenger-group', groupId, 'skills']})
      toast.success(variables.method === 'POST' ? '已复制到群技能库' : '已删除技能')
    },
    onError: error => toast.error(error.message),
  })
  const rows = skills.data?.items ?? []
  const loadAgents: LoadSkillAgents = (id, offset, limit) => request(groupId,
    '/skills/' + encodeURIComponent(id) + '/agents?' + new URLSearchParams({
      hub: String(hub), offset: String(offset), limit: String(limit),
    }))
  const loadDetail = (id: string) => request<Skill>(groupId, '/skills/' + encodeURIComponent(id) + '?' + new URLSearchParams({hub: String(hub)}))
  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent expandable className='sm:max-w-5xl h-[75dvh] grid-rows-[auto_auto_minmax(0,1fr)_auto]'>
        <DialogHeader className='pe-14'>
          <DialogTitle>群技能</DialogTitle>
          <DialogDescription>
            {hub ? '复制时会一并保存技能正文和附件。原技能更新或删除，不影响群内副本。'
              : '本群智能体共用这些技能。来自 SkillHub 的副本独立保存，不随原技能更新或删除。'}
          </DialogDescription>
        </DialogHeader>
        <div className='flex flex-wrap items-center gap-2'>
          <Input className='h-8 w-64' value={search} onChange={event => setSearch(event.target.value)} placeholder='搜索技能' aria-label='搜索技能' />
          <TableRefresh busy={skills.isFetching} refresh={() => void skills.refetch()} />
          {canManage && <Button className='ml-auto' variant='outline' size='sm' onClick={() => {setHub(!hub); setSearch('')}}>
            {hub ? '返回群技能库' : <><Plus />从 SkillHub 复制</>}
          </Button>}
        </div>
        <ScrollArea className='min-h-0' viewportClassName='p-1.5 [&>div]:!block'>
          {skills.isPending && <LoadingIndicator label='正在加载群技能' />}
          {skills.isError && <Button size='sm' variant='outline' onClick={() => void skills.refetch()}>重新加载</Button>}
          {skills.isSuccess && (rows.length ? <CardGrid label={hub ? 'SkillHub' : '群技能库'}>
            {rows.map(skill => <SkillCard key={skill.id} queryPrefix={['messenger-group', groupId, 'skills', hub, scope]} skill={skill} hub={hub} showAdded={hub}
              busy={change.isPending} canAdd={hub && canManage && !skill.is_added} addLabel='复制到群技能库' skillHubLabel='SkillHub 副本'
              canShare={false} canDelete={!hub && skill.can_delete && canManage}
              usageLabel={hub ? '绑定智能体' : '可用智能体'} loadDetail={loadDetail} loadAgents={loadAgents}
              downloadUrl={path(groupId) + '/skills/' + encodeURIComponent(skill.id) + '/download?' + new URLSearchParams({hub: String(hub)})}
              onAdd={() => change.mutate({id: skill.id, method: 'POST'})} onRemove={() => setRemove(skill)} />)}
          </CardGrid> : <EmptyView text='暂无结果' />)}
        </ScrollArea>
        <div className='pt-2'><TablePagination {...paging} pageCount={tablePageCount(skills.data?.total, paging.pageSize)} pending={skills.isFetching} /></div>

        {remove && <DeleteConfirmation title='删除技能' name={remove.name} consequence='群智能体将无法继续使用该技能。'
          close={() => setRemove(null)} remove={() => change.mutateAsync({id: remove.id, method: 'DELETE'}).then(() => undefined)} />}
      </DialogContent>
    </Dialog>
  )
}

const statuses: Record<string, string> = {
  pending: '待执行', queued: '等待执行', running: '执行中', waiting: '等待协作', waiting_child: '等待子智能体', awaiting_reply: '等待答复', timed_out: '等待超时', completed: '已完成', failed: '失败', stopped: '已停止',
}
const terminal = new Set(['completed', 'failed', 'stopped', 'timed_out'])
function taskStatus(task: { status: string; phase?: string }) {
  if (task.status === 'running' && task.phase === 'planning') return '规划中'
  if (task.status === 'running' && task.phase === 'synthesis') return '汇总中'
  return statuses[task.status] ?? task.status
}

function buildGroupGraph(rows: CollaborationNode[], rootId: string) {
  const byId = new Map(rows.map(row => [row.id, row]))
  const ordered: CollaborationNode[] = []
  const visited = new Set<string>()
  function visit(row: CollaborationNode) {
    if (visited.has(row.id)) return
    visited.add(row.id)
    const dependency = row.dependency_id ? byId.get(row.dependency_id) : undefined
    if (dependency) visit(dependency)
    ordered.push(row)
  }
  rows.forEach(visit)
  const indices = new Map(ordered.map((row, index) => [row.id, index]))
  const names = Object.fromEntries(ordered.map(row => [row.agent_id, row.agent_name]))
  const steps: BoardStep[] = ordered.map(row => {
    const state: BoardStep['state'] = row.status === 'waiting' ? 'running' : ['stopped', 'waiting_child', 'awaiting_reply', 'timed_out'].includes(row.status) ? 'paused' :
      ['pending', 'queued', 'running', 'completed', 'failed'].includes(row.status) ? row.status as BoardStep['state'] : 'pending'
    const parent = row.dependency_id ? indices.get(row.dependency_id) ?? null : null
    return {title: row.title, instruction: row.instruction, agent_id: row.agent_id, state, parent,
      status_label: ['waiting', 'waiting_child', 'awaiting_reply', 'timed_out', 'stopped'].includes(row.status) || row.status === 'running' && ['planning', 'synthesis'].includes(row.phase ?? '') ? taskStatus(row) : undefined,
      blocked: !!row.dependency_id && row.dependency_id !== rootId && byId.get(row.dependency_id)?.status !== 'completed',
      output: row.answer, error: row.error}
  })
  return {ordered, board: {steps, candidate_names: names, definition: {member_names: names}}}
}

function taskTone(status: string): StatusTone {
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'running') return 'info'
  if (['waiting', 'waiting_child', 'awaiting_reply', 'timed_out'].includes(status)) return 'warning'
  return 'neutral'
}

function TaskRow({ task, selected, choose }: { task: TaskSummary; selected: boolean; choose: (id: string) => void }) {
  return (
    <Item asChild size='sm' variant={selected ? 'muted' : 'default'}>
      <button type='button' aria-pressed={selected} className='w-full min-w-0 max-w-full cursor-pointer flex-nowrap overflow-hidden text-start' onClick={() => choose(task.id)}>
        <ItemContent className='min-w-0'>
          <ItemTitle className='block w-full truncate' title={task.title}>{task.title}</ItemTitle>
          <ItemDescription className='truncate'>{task.initiator_name} · {formatTableDate(task.created_at)}</ItemDescription>
        </ItemContent>
        <span className='shrink-0'><StatusBadge tone={taskTone(task.status)}>{taskStatus(task)}</StatusBadge></span>
      </button>
    </Item>
  )
}

function TaskQueueEmpty({ label }: { label: string }) {
  return (
    <Empty className='p-2 md:p-2' title={label}>
      <EmptyHeader>
        <EmptyMedia variant='icon'><Inbox /></EmptyMedia>
        <EmptyTitle className='sr-only'>{label}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  )
}

function AgentTaskHistory({ groupId, agent, selected, choose }: {
  groupId: string; agent: AgentTasks; selected: string | null; choose: (id: string) => void
}) {
  const client = useQueryClient()
  const key = ['messenger-group', groupId, 'task-history', agent.id]
  const signature = agent.tasks.map(task => task.id).join(',')
  const previous = useRef(signature)
  const history = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => request<TaskHistory>(groupId, '/task-queue/' + encodeURIComponent(agent.id) + '/history?' + new URLSearchParams({ offset: String(pageParam), limit: '12' })),
    initialPageParam: 0,
    getNextPageParam: last => last.next_offset ?? undefined,
    staleTime: 1000,
  })
  useEffect(() => {
    if (signature !== previous.current) {
      previous.current = signature
      void client.invalidateQueries({queryKey: key}, {cancelRefetch: false})
    }
  }, [signature, client, groupId, agent.id])
  const tasks = [...new Map((history.data?.pages.flatMap(page => page.items) ?? []).map(task => [task.id, task])).values()]
  return <div className='space-y-1 border-t pt-2'>
    <div className='px-2 text-xs font-medium text-muted-foreground'>已结束</div>
    {history.isPending && <LoadingIndicator compact label='正在加载已结束任务' />}

    {history.isError && <Button variant='outline' size='sm' onClick={() => void history.refetch()}>重新加载</Button>}
    {tasks.map(task => <TaskRow key={task.id} task={task} selected={selected === task.id} choose={choose} />)}
    {!history.isPending && !history.isError && !tasks.length && <TaskQueueEmpty label='暂无已结束任务' />}
    {history.hasNextPage && <Button variant='ghost' size='sm' disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>加载更多</Button>}
  </div>
}

function AgentTaskQueue({ groupId, agents, selected, choose }: {
  groupId: string; agents: AgentTasks[]; selected: string | null; choose: (id: string) => void
}) {
  const [historyAgents, setHistoryAgents] = useState<Set<string>>(() => new Set())
  const historyId = useId()
  function toggleHistory(agentId: string, checked: boolean) {
    setHistoryAgents(previous => {
      const next = new Set(previous)
      if (checked) next.add(agentId)
      else next.delete(agentId)
      return next
    })
  }
  return <Accordion multiple defaultValue={agents.filter(agent => agent.tasks.length).map(agent => agent.id)}>
    {agents.map(agent => {
      const running = agent.tasks.filter(task => task.status === 'running')
      const waiting = agent.tasks.filter(task => task.status !== 'running')
      const showFinished = historyAgents.has(agent.id)
      const switchId = historyId + agent.id
      return <AccordionItem key={agent.id} value={agent.id}>
        <AccordionTrigger className='items-center gap-2'>
          <span className='flex min-w-0 flex-1 items-center gap-2'>
            <Bot className='size-4 shrink-0 text-muted-foreground' />
            <span className='min-w-0 truncate' title={agent.name}>{agent.name}</span>
          </span>
          <span className='flex shrink-0 items-center gap-1'>
            {running.length > 0 && <StatusBadge tone='info'>执行 {running.length}</StatusBadge>}
            {waiting.length > 0 && <Badge variant='outline'>待处理 {waiting.length}</Badge>}
            {!agent.tasks.length && <Badge variant='secondary'>空闲</Badge>}
          </span>
        </AccordionTrigger>
        <AccordionContent>
          <div className='space-y-1 p-1'>
            {running.length > 0 && <div className='px-2 text-xs font-medium text-muted-foreground'>正在执行</div>}
            {running.map(task => <TaskRow key={task.id} task={task} selected={selected === task.id} choose={choose} />)}
            {waiting.length > 0 && <div className='px-2 text-xs font-medium text-muted-foreground'>待执行及等待</div>}
            {waiting.map(task => <TaskRow key={task.id} task={task} selected={selected === task.id} choose={choose} />)}
            <div className='flex items-center gap-2 px-2 py-2'>
              <Switch id={switchId} checked={showFinished} onCheckedChange={checked => toggleHistory(agent.id, checked)} />
              <Label htmlFor={switchId}>显示已结束任务</Label>
            </div>
            {showFinished && <AgentTaskHistory groupId={groupId} agent={agent} selected={selected} choose={choose} />}
          </div>
        </AccordionContent>
      </AccordionItem>
    })}
  </Accordion>
}

function GroupTaskDetails({ task, choose, stop, stopping, onReply }: {
  onReply: (question: GroupQuestion) => void
  task: Task; choose: (id: string) => void; stop: (id: string) => void; stopping: boolean
}) {
  const rows = task.collaboration ?? []
  const graph = buildGroupGraph(rows, task.root_id)
  const work = rows.filter(row => row.id !== task.root_id)
  const completed = work.filter(row => row.status === 'completed').length
  const failed = work.filter(row => row.status === 'failed' || row.status === 'stopped').length
  const finish = completed + failed
  const percent = work.length ? Math.round(finish / work.length * 100) : terminal.has(task.status) && task.status !== 'timed_out' ? 100 : 0
  const canStop = task.can_stop && (task.status === 'timed_out' || !terminal.has(task.status) || rows.some(row => !terminal.has(row.status)))
  return <div className='space-y-4'>
    <div className='flex items-start justify-between gap-2'>
      <div className='min-w-0 space-y-1'>
        <div className='flex flex-wrap items-center gap-2'><h3 className='break-words font-medium'>{task.title}</h3><StatusBadge tone={taskTone(task.status)}>{taskStatus(task)}</StatusBadge></div>
        <div className='text-xs text-muted-foreground'>{task.agent_name} · {task.initiator_name} · {formatTableDate(task.created_at)}</div>
      </div>
      {canStop && <Button variant='outline' size='sm' disabled={stopping} onClick={() => stop(task.id)}>{work.length ? '停止协作' : '停止任务'}</Button>}
    </div>
    {work.length > 0 && <>
      <div className='space-y-2'>
        <div className='flex flex-wrap items-center justify-between gap-2 text-sm'><span>协作进度</span><span className='text-muted-foreground'>完成 {completed}/{work.length} · 失败或停止 {failed}</span></div>
        <Progress value={percent} />
      </div>

      <Accordion>
        <AccordionItem value='relations'>
          <AccordionTrigger>协作关系</AccordionTrigger>
          <AccordionContent>
            <Card className='min-w-0 overflow-hidden p-0'>
              <Suspense fallback={<LoadingIndicator className='h-96' label='正在加载协作关系' />}>
                <RelationshipGraph key={task.root_id} board={graph.board} selectedAgent={task.agent_id}
                  onInspect={index => {const id = graph.ordered[index]?.id; if (id) choose(id)}} />
              </Suspense>
            </Card>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </>}
    {task.question && ['awaiting_reply', 'timed_out'].includes(task.status) && <div className='space-y-1 text-sm'>
      <Badge variant='outline'>{taskStatus(task)}</Badge>
      <p className='whitespace-pre-wrap break-words'>{task.question}</p>
      {task.waiting_until && <p className='text-muted-foreground'>等待 {task.initiator_name} 答复至 {formatTableDate(task.waiting_until)}</p>}
      {task.reply && <Button size='sm' variant='outline' onClick={() => task.reply && onReply(task.reply)}>{task.reply.timed_out ? '回复并恢复' : '回复'}</Button>}
    </div>}
    <h3 className='text-sm font-medium'>执行详情</h3>
    <RunTrace steps={task.trace ?? []} />
    {task.error && <p className='text-sm text-destructive'>{task.error}</p>}
    {task.answer && <p className='whitespace-pre-wrap break-words text-sm'>{task.answer}</p>}
  </div>
}

export function GroupTasks({ groupId, close, onReply }: {groupId: string; close: () => void; onReply: (question: GroupQuestion) => void}) {
  const client = useQueryClient()
  const [selected, setSelected] = useState<string | null>(null)
  const query = useQuery({
    queryKey: ['messenger-group', groupId, 'task-queue'],
    queryFn: () => request<{agents: AgentTasks[]}>(groupId, '/task-queue'),
    refetchInterval: state => state.state.data?.agents.some(agent => agent.tasks.length > 0) ? 2000 : 8000,
  })
  const detail = useQuery({
    queryKey: ['messenger-group', groupId, 'task', selected],
    queryFn: () => request<Task>(groupId, '/tasks/' + selected),
    enabled: !!selected,
    refetchInterval: state => {
      const task = state.state.data
      return task && (!terminal.has(task.status) || task.collaboration?.some(row => !terminal.has(row.status))) ? 2000 : false
    },
  })
  const stop = useMutation({
    mutationFn: (id: string) => request(groupId, '/tasks/' + id + '/stop', 'POST'),
    onSuccess: () => void client.invalidateQueries({queryKey: ['messenger-group', groupId]}),
    onError: error => toast.error(error.message),
  })
  return <Dialog open onOpenChange={open => {if (!open) close()}}>
    <DialogContent expandable className='sm:max-w-6xl h-[80dvh] grid-rows-[auto_minmax(0,1fr)]'>
      <DialogHeader><DialogTitle>群任务</DialogTitle><DialogDescription className='sr-only'>智能体任务队列与执行详情</DialogDescription></DialogHeader>
      <div className='grid min-h-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3'>
        <div className='flex min-h-0 min-w-0 flex-col gap-2'>
          <ScrollArea className='min-h-0 min-w-0 flex-1' viewportClassName='p-1.5 [&>div]:!block'>
            {query.isPending && <LoadingIndicator label='正在加载群任务' />}
            {query.isError && <Button variant='outline' size='sm' onClick={() => void query.refetch()}>重新加载</Button>}
            {query.data && (query.data.agents.length
              ? <AgentTaskQueue groupId={groupId} agents={query.data.agents} selected={selected} choose={setSelected} />
              : <EmptyView text='暂无结果' />)}
          </ScrollArea>
        </div>
        <ScrollArea className='min-h-0 min-w-0 border-l' viewportClassName='p-3'>
          {!query.isPending && !selected && <EmptyView text='选择任务查看详情' />}
          {selected && detail.isPending && <LoadingIndicator label='正在加载任务详情' />}
          {detail.isError && <Button variant='outline' size='sm' onClick={() => void detail.refetch()}>重新加载</Button>}

          {detail.data && <GroupTaskDetails onReply={onReply} task={detail.data} choose={setSelected} stop={id => stop.mutate(id)} stopping={stop.isPending} />}
        </ScrollArea>
      </div>
    </DialogContent>
  </Dialog>
}

function fileSize(size: number | null) {
  if (size === null) return '—'
  if (size >= 1024 ** 2) return (size / 1024 ** 2).toFixed(1) + ' MiB'
  return size >= 1024 ? (size / 1024).toFixed(1) + ' KiB' : size + ' B'
}

export function GroupFiles({ groupId, scope, canReadFiles, canWriteFiles, close }: {
  groupId: string; scope: string; canReadFiles: boolean; canWriteFiles: boolean; close: () => void
}) {
  const client = useQueryClient()
  const agents = useGroupAgents(groupId)
  const canManage = !!agents.data?.can_manage
  const [importing, setImporting] = useState(false)
  const [creating, setCreating] = useState(false)
  const [rename, setRename] = useState<GroupFile | null>(null)
  const [move, setMove] = useState<GroupFile | null>(null)
  const [preview, setPreview] = useState<GroupFile | null>(null)
  const [exporting, setExporting] = useState<{file: GroupFile; requestId: string} | null>(null)
  const [pendingDelete, setPendingDelete] = useState<GroupFile | null>(null)
  const [name, setName] = useState('')
  const [parents, setParents] = useState<GroupFile[]>([])
  const [q, setQ] = useState('')
  const parent = parents[parents.length - 1]
  const term = useDebouncedSearch(q.trim())
  const paging = useServerTablePage(JSON.stringify([parent?.id, term]))
  const files = useQuery({queryKey: ['messenger-group', groupId, 'files', parent?.id, term, paging.offset, paging.pageSize],
    queryFn: () => request<{items: GroupFile[]; next_offset: number | null}>(groupId, '/files?' + new URLSearchParams({
      parent_id: parent?.id ?? '', q: term, offset: String(paging.offset), limit: String(paging.pageSize),
    }))})
  const tree = useQuery({queryKey: ['messenger-group', groupId, 'file-tree'], queryFn: () => request<{items: GroupFile[]}>(groupId, '/files/tree')})
  function refresh() {
    void client.invalidateQueries({queryKey: ['messenger-group', groupId, 'files']})
    void client.invalidateQueries({queryKey: ['messenger-group', groupId, 'file-tree']})
  }
  const change = useMutation({mutationFn: ({suffix, body}: {suffix: string; body: unknown}) => request(groupId, suffix, 'POST', body),
    onSuccess: () => {setImporting(false); setCreating(false); setRename(null); setMove(null); toast.success('操作成功'); refresh()},
    onError: e => toast.error(e.message)})
  const save = useMutation({mutationFn: (folder: {folder_id: string | null; new_folder?: string}) =>
    request(groupId, '/files/export', 'POST', {...folder, entry_id: exporting!.file.id, request_id: exporting!.requestId}),
    onSuccess: () => {setExporting(null); void client.invalidateQueries({queryKey: ['personal-files']}); toast.success('已保存到个人网盘')},
    onError: e => toast.error(e.message)})
  function openFolder(file: GroupFile) {
    const byId = new Map((tree.data?.items ?? []).map(item => [item.id, item]))
    const chain = [file]
    let id = file.parent_id
    while (id && byId.has(id) && !chain.some(item => item.id === id)) {
      const ancestor = byId.get(id)!
      chain.unshift(ancestor)
      id = ancestor.parent_id
    }
    setParents(chain); setQ('')
  }
  return <Dialog open onOpenChange={open => {if (!open) close()}}>
    <DialogContent expandable className='sm:max-w-4xl h-[75dvh] grid-rows-[auto_auto_auto_minmax(0,1fr)_auto]'>
      <DialogHeader><DialogTitle>群文件</DialogTitle><DialogDescription className='sr-only'>浏览群工作空间</DialogDescription></DialogHeader>
      <Breadcrumb><BreadcrumbList>
        <BreadcrumbItem>{parents.length ? <BreadcrumbLink asChild><button type='button' onClick={() => {setParents([]); setQ('')}}>家目录</button></BreadcrumbLink> : <BreadcrumbPage>家目录</BreadcrumbPage>}</BreadcrumbItem>
        {parents.map((folder, index) => <Fragment key={folder.id}><BreadcrumbSeparator /><BreadcrumbItem>{index === parents.length - 1 ? <BreadcrumbPage>{folder.name}</BreadcrumbPage> :
          <BreadcrumbLink asChild><button type='button' onClick={() => {setParents(rows => rows.slice(0, index + 1)); setQ('')}}>{folder.name}</button></BreadcrumbLink>}</BreadcrumbItem></Fragment>)}
      </BreadcrumbList></Breadcrumb>
      <div className='flex flex-wrap items-center gap-2'>
        <Input className='h-8 w-48' placeholder='搜索文件' value={q} onChange={e => setQ(e.target.value)} />
        <TableRefresh busy={files.isFetching} refresh={refresh} />
        <div className='ml-auto flex items-center gap-2'>
          {canManage && <Button variant='outline' size='icon-sm' title='新建文件夹' aria-label='新建文件夹' onClick={() => {setName(''); setCreating(true)}}><FolderPlus /></Button>}
          {canReadFiles && <Button size='sm' onClick={() => setImporting(true)}><Plus />添加文件</Button>}
        </div>
      </div>
      <ScrollArea className='min-h-0' viewportClassName='p-1.5'>
        <Table aria-label='群文件'><TableHeader><TableRow><TableHead>名称</TableHead><TableHead>大小</TableHead><TableHead>更新时间</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            {files.isPending && <TableLoadingRow columns={4} label='正在加载群文件' />}
            {files.isSuccess && !files.data.items.length && <TableEmptyRow columns={4} />}
            {files.isError && !files.data?.items.length && <TableRow><TableCell colSpan={4} className='text-center'>
              <Button variant='outline' size='sm' onClick={() => void files.refetch()}>重新加载群文件</Button>
            </TableCell></TableRow>}
            {files.data?.items.map(file => <TableRow key={file.id}>
            <TableCell className='min-w-0 max-w-56'><div className='flex min-w-0 items-center gap-2'>
              {file.kind === 'folder' ? <Folder className='size-4 shrink-0 text-blue-500' /> : <FileTypeIcon file={file} />}
              {file.kind === 'folder' ? <button type='button' className='min-w-0 cursor-pointer truncate text-left hover:underline' onClick={() => openFolder(file)} title={file.name}>{file.name}</button> :
              <a className='min-w-0 truncate hover:underline' href={path(groupId) + '/files/' + file.id + '/download'} onClick={event => {event.preventDefault(); setPreview(file)}} title={file.name}>{file.name}</a>}
            </div></TableCell>
            <TableCell className='whitespace-nowrap'>{fileSize(file.size)}</TableCell>
            <TableCell className='whitespace-nowrap tabular-nums'>{formatTableDate(file.updated_at)}</TableCell>
            <TableCell className='text-right'><DropdownMenu><DropdownMenuTrigger asChild><Button variant='ghost' size='icon-sm' title='更多' aria-label={file.name + ' 操作'}><Ellipsis /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align='end'>
                <DropdownMenuItem asChild><a href={path(groupId) + '/files/' + file.id + '/download'} download>{file.kind === 'folder' ? '打包下载' : '下载'}</a></DropdownMenuItem>
                {canReadFiles && canWriteFiles && <DropdownMenuItem onSelect={() => setExporting({file, requestId: createRequestId()})}>保存到网盘</DropdownMenuItem>}
                {canManage && <><DropdownMenuItem onSelect={() => {setName(file.name); setRename(file)}}>重命名</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setMove(file)}>移动</DropdownMenuItem>
                  <DropdownMenuItem variant='destructive' onSelect={() => setPendingDelete(file)}>删除</DropdownMenuItem></>}
              </DropdownMenuContent></DropdownMenu></TableCell>
          </TableRow>)}</TableBody></Table>
      </ScrollArea>
      <div className='pt-2'><TablePagination {...paging} hasNext={files.data?.next_offset != null} pending={files.isFetching} /></div>
      {preview && <MessengerFilePreview source={{name: preview.name, size: preview.size ?? 0, url: path(groupId) + '/files/' + preview.id + '/download'}} close={() => setPreview(null)} />}
      {importing && <SharePicker scope={scope} kinds={['file']} title='添加个人网盘文件' action='添加' pending={change.isPending} close={() => setImporting(false)} onSend={share => change.mutate({suffix: '/files/import', body: {entry_id: share.resource_id, parent_id: parent?.id ?? ''}})} />}
      {exporting && <SaveFileDialog scope={scope} name={exporting.file.name} pending={save.isPending} close={() => setExporting(null)} onSave={folder => save.mutate(folder)} />}
      {move && <SaveFileDialog scope={scope} name={move.name} title='移动到群目录' action='移动' allowCreate={false} folderSource={{
        key: ['messenger-group', groupId, 'file-tree'], load: () => request<{items: FolderEntry[]}>(groupId, '/files/tree'),
      }} pending={change.isPending} close={() => setMove(null)} onSave={folder => change.mutate({suffix: '/files/operate', body: {action: 'move', ids: [move.id], parent_id: folder.folder_id}})} />}
      {(creating || rename) && <Dialog open onOpenChange={open => {if (!open) {setCreating(false); setRename(null)}}}><DialogContent><DialogHeader><DialogTitle>{creating ? '新建文件夹' : '重命名'}</DialogTitle><DialogDescription className='sr-only'>输入名称</DialogDescription></DialogHeader><Input value={name} onChange={e => setName(e.target.value)} /><DialogFooter><Button disabled={!name.trim() || change.isPending} onClick={() => change.mutate({suffix: '/files/operate', body: creating ? {action: 'mkdir', name, parent_id: parent?.id ?? null} : {action: 'rename', name, entry_id: rename?.id}})}>保存</Button></DialogFooter></DialogContent></Dialog>}
      {pendingDelete && <DeleteConfirmation title='删除' name={pendingDelete.name} consequence={pendingDelete.kind === 'folder' ? '目录内所有文件也将被删除。' : '删除后无法恢复。'} close={() => setPendingDelete(null)} remove={async () => {
        await request(groupId, '/files/operate', 'POST', {action: 'delete', ids: [pendingDelete.id]}); refresh(); toast.success('已删除')
      }} />}
    </DialogContent>
  </Dialog>
}

import { Fragment, lazy, Suspense, useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Ellipsis, Folder, FolderPlus, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { OverflowTags } from '@/components/overflow-tags'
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
import { Item, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SharePicker, SaveFileDialog, useDebouncedSearch } from './dialogs'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import type { ReactNode } from 'react'
import { MessengerFilePreview } from './file-preview-dialog'
import { TablePagination, useServerTablePage } from '@/components/table-pagination'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { FileTypeIcon } from '@/components/file-type-icon'
import { formatTableDate } from '@/lib/table-date'
import { createRequestId } from '@/features/uploads/upload-api'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import type { Folder as FolderEntry } from './api'
import { Progress } from '@/components/ui/progress'
import type { BoardStep } from '@/features/collaboration/api'
import { RunTrace } from '@/features/chat/run-trace'
import type { RunStep } from '@/features/chat/api'
import { EmptyView } from '@/components/empty-view'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'

const RelationshipGraph = lazy(() => import('@/features/collaboration/relations').then(module => ({default: module.RelationshipGraph})))

type Named = { id: string; name: string; description?: string }
export type GroupAgent = Named & { tags?: string[]; version?: number; provider_id?: string; profile?: string; tools?: string[]; knowledge_bases?: string[]; mcp?: string[]; memory_enabled?: boolean }
type Skill = Named & { source_id?: string }
type CollaborationNode = { id: string; parent_id?: string | null; dependency_id?: string | null; agent_id: string; agent_name: string; title: string; instruction: string; status: string; answer?: string; error?: string; phase?: string; plan_index?: number }
type Task = { id: string; phase?: string; question?: string; waiting_until?: string; collaboration?: CollaborationNode[]; parent_id?: string | null; root_id: string; agent_name: string; initiator_name: string; instruction: string; status: string; answer?: string; error?: string; trace?: RunStep[]; can_stop: boolean }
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
    onSuccess: () => { void client.invalidateQueries({queryKey: ['messenger-group']}); toast.success('已保存'); close() },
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
      {agent && detail.isPending && <p role='status' className='p-4 text-sm text-muted-foreground'>正在加载详情…</p>}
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
  const id = useId()
  const term = query.trim().toLowerCase()
  const rows = agents.filter(agent => selected.includes(agent.id) || agent.name.toLowerCase().includes(term))
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild><div id={anchorId}>{children}</div></PopoverAnchor>
      <PopoverContent side='top' align='start' className='w-64 p-2'
        onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => {
          if (event.target instanceof Node && document.getElementById(anchorId)?.contains(event.target)) event.preventDefault()
        }}>
        <ScrollArea className='max-h-60' viewportClassName='max-h-60 p-1'>
          <div className='space-y-2'>
            {rows.map(agent => {
              const checked = selected.includes(agent.id)
              const checkboxId = id + agent.id
              return <div key={agent.id} className='flex items-center gap-2'>
                <Checkbox id={checkboxId} checked={checked} disabled={!checked && selected.length >= 8}
                  onCheckedChange={value => onSelect(value === true ? [...selected, agent.id] : selected.filter(item => item !== agent.id))} />
                <Label htmlFor={checkboxId} className='min-w-0 flex-1 cursor-pointer'><span className='truncate' title={agent.name}>{agent.name}</span></Label>
              </div>
            })}
            {!rows.length && <EmptyView text='暂无结果' />}
          </div>
        </ScrollArea>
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
      request<{agent: GroupAgent; pending_knowledge: number}>(groupId, '/agents/' + agentId + '/copy', 'POST', {target_group_id: targetGroupId}),
    onSuccess: data => {
      void client.invalidateQueries({queryKey: ['messenger-group']})
      setSearch('')
      toast.success('已创建' + data.agent.name, {description: data.pending_knowledge ? data.pending_knowledge + ' 个知识库需单独授权后才能使用' : undefined})
    },
    onError: error => toast.error(error.message),
  })
  const deletion = useMutation({mutationFn: () => request(remove!.groupId, '/agents/' + remove!.agent.id, 'DELETE'),
    onSuccess: () => {setRemove(null); void client.invalidateQueries({queryKey: ['messenger-group']}); toast.success('已删除')}, onError: e => toast.error(e.message)})
  return <>
    <div className='flex items-center gap-2'><Input className='h-8 w-44' value={search} onChange={e => setSearch(e.target.value)} placeholder='搜索名称' /><TableRefresh busy={groups.isFetching} refresh={() => void groups.refetch()} /></div>
    {groups.data?.groups.map(group => {
      const term = search.trim().toLowerCase()
      const rows = group.items.filter(agent => !term || agent.name.toLowerCase().includes(term) || group.name.toLowerCase().includes(term))
      if (term && !rows.length && !group.name.toLowerCase().includes(term)) return null
      return <section key={group.id} className='flex flex-col gap-3'>
        <div className='flex items-center justify-between gap-2 border-b pb-2'><h2 className='font-medium'>{group.name}</h2>{group.can_manage && <div className='flex gap-2'><Button size='sm' onClick={() => setEditor({groupId: group.id})}><Plus />新建智能体</Button></div>}</div>
        {rows.length ? <CardGrid label={group.name}>{rows.map(agent => <Card key={agent.id} role='listitem' className={'w-full min-w-0 gap-4 py-5' + (group.can_manage ? ' cursor-pointer hover:border-ring/40 hover:bg-accent/20 hover:shadow-md' : '')} onClick={event => {if (group.can_manage && !(event.target as HTMLElement).closest('button,[role=menuitem]')) setEditor({groupId: group.id, agent})}}>
          <CardHeader className='flex min-w-0 flex-row items-center gap-3 px-5'><div className='flex size-11 shrink-0 items-center justify-center rounded-md border'><Bot className='size-5' /></div><div className='min-w-0 flex-1'><CardTitle className='truncate'>{agent.name}</CardTitle></div>{group.can_manage && <DropdownMenu><DropdownMenuTrigger asChild><Button size='icon-sm' variant='ghost' title='更多'><Ellipsis /></Button></DropdownMenuTrigger><DropdownMenuContent align='end'><DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={copying.isPending}>复制</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>{groups.data?.groups.filter(target => target.can_manage).map(target => <DropdownMenuItem key={target.id} onSelect={() => copying.mutate({groupId: group.id, agentId: agent.id, targetGroupId: target.id})}>{target.name}</DropdownMenuItem>)}</DropdownMenuSubContent>
          </DropdownMenuSub><DropdownMenuItem variant='destructive'  onSelect={() => setRemove({groupId: group.id, agent})}>删除</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}</CardHeader>
          <CardContent className='px-5'><CardDescription className='line-clamp-2 h-10 break-words leading-5'>{agent.description || '无描述'}</CardDescription>{!!agent.tags?.length && <OverflowTags tags={agent.tags} />}</CardContent>
        </Card>)}</CardGrid> : <EmptyView text='暂无结果' />}
      </section>
    })}
    {!groups.isPending && !groups.data?.groups.length && <EmptyView text='暂无结果' />}
    {editor && <GroupAgentEditor groupId={editor.groupId} agent={editor.agent} scope={scope} tagOptions={(groups.data?.groups.find(group => group.id === editor.groupId)?.items ?? []).flatMap(agent => agent.tags ?? [])} close={() => setEditor(null)} />}
    <AlertDialog open={!!remove} onOpenChange={open => {if (!open) setRemove(null)}}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除{remove?.agent.name}？</AlertDialogTitle><AlertDialogDescription>该智能体的长期记忆也会一并删除。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={() => deletion.mutate()}>删除</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>
}

export function GroupSkillManagement({ groupId, close }: { groupId: string; close: () => void }) {
  const client = useQueryClient()
  const agents = useGroupAgents(groupId)
  const [hub, setHub] = useState(false)
  const [search, setSearch] = useState('')
  const [remove, setRemove] = useState<Skill | null>(null)
  const skills = useQuery({queryKey: ['messenger-group', groupId, 'skills'], queryFn: () => request<{items: Skill[]}>(groupId, '/skills')})
  const term = useDebouncedSearch(search)
  const hubSkills = useQuery({queryKey: ['messenger-group', groupId, 'hub', term], queryFn: () => request<{items: Skill[]}>(groupId, '/skills?' + new URLSearchParams({hub: 'true', q: term})), enabled: hub && !!agents.data?.can_manage})
  const change = useMutation({mutationFn: ({id, method}: {id: string; method: string}) => request(groupId, '/skills/' + id, method),
    onSuccess: () => {setRemove(null); void client.invalidateQueries({queryKey: ['messenger-group', groupId, 'skills']}); toast.success('操作成功')}, onError: e => toast.error(e.message)})
  const rows = hub ? hubSkills.data?.items ?? [] : (skills.data?.items ?? []).filter(s => s.name.toLowerCase().includes(search.toLowerCase()))
  return <Dialog open onOpenChange={open => {if (!open) close()}}><DialogContent expandable className='sm:max-w-3xl h-[75dvh] grid-rows-[auto_auto_minmax(0,1fr)]'>
    <DialogHeader><DialogTitle>群技能</DialogTitle><DialogDescription className='sr-only'>群智能体共享技能库</DialogDescription></DialogHeader>
    <div className='flex items-center gap-2'><Input className='h-8' value={search} onChange={e => setSearch(e.target.value)} placeholder='搜索技能' />{agents.data?.can_manage && <Button variant='outline' size='sm' onClick={() => {setHub(!hub); setSearch('')}}>{hub ? '返回群技能库' : '从 SkillHub 添加'}</Button>}</div>
    <ScrollArea className='min-h-0' viewportClassName='p-1.5'><div className='space-y-2'>{rows.map(skill => <Item key={skill.id} variant='outline' size='sm'><ItemContent><ItemTitle>{skill.name}</ItemTitle><ItemDescription>{skill.description || '无描述'}</ItemDescription></ItemContent>
      {agents.data?.can_manage && <ItemActions>{hub ? <Button size='sm' variant='outline' disabled={change.isPending || skills.data?.items.some(s => s.source_id === skill.id)} onClick={() => change.mutate({id: skill.id, method: 'POST'})}>{skills.data?.items.some(s => s.source_id === skill.id) ? '已在库中' : '添加'}</Button> : <Button size='icon-sm' variant='destructive' onClick={() => setRemove(skill)} title='删除'><Trash2 /></Button>}</ItemActions>}</Item>)}{!rows.length && <EmptyView text='暂无结果' />}</div></ScrollArea>
    <AlertDialog open={!!remove} onOpenChange={open => {if (!open) setRemove(null)}}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除{remove?.name}？</AlertDialogTitle><AlertDialogDescription>群智能体将无法继续使用该技能。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={() => remove && change.mutate({id: remove.id, method: 'DELETE'})}>删除</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </DialogContent></Dialog>
}

const statuses: Record<string, string> = {
  pending: '待执行', queued: '等待执行', running: '执行中', waiting: '等待协作', waiting_child: '等待子智能体', awaiting_reply: '等待答复', timed_out: '等待超时', completed: '已完成', failed: '失败', stopped: '已停止',
}
const terminal = new Set(['completed', 'failed', 'stopped'])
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

export function GroupTasks({ groupId, close }: {groupId: string; close: () => void}) {
  const client = useQueryClient()
  const [selected, setSelected] = useState('')
  const [selectedNode, setSelectedNode] = useState<string | null>(null)
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null)
  const query = useQuery({queryKey: ['messenger-group', groupId, 'tasks'], queryFn: () => request<{items: Task[]}>(groupId, '/tasks?roots_only=true'), refetchInterval: 2000})
  const current = query.data?.items.find(t => t.id === selected) ?? query.data?.items[0]
  const detail = useQuery({queryKey: ['messenger-group', groupId, 'task', current?.id, current?.status],
    queryFn: () => request<Task>(groupId, '/tasks/' + current?.id), enabled: !!current,
    refetchInterval: current && !terminal.has(current.status) ? 1500 : false})
  const rows = detail.data?.collaboration ?? []
  const graph = buildGroupGraph(rows, current?.id ?? '')
  const node = rows.find(row => row.id === selectedNode)
  const nodeDetail = useQuery({queryKey: ['messenger-group', groupId, 'task-node', node?.id, node?.status],
    queryFn: () => request<Task>(groupId, '/tasks/' + node?.id + '?include_collaboration=false'),
    enabled: !!node && node.id !== current?.id, refetchInterval: node && !terminal.has(node.status) ? 1500 : false})
  const inspected = node && node.id !== current?.id ? nodeDetail.data : detail.data
  const stop = useMutation({mutationFn: (id: string) => request(groupId, '/tasks/' + id + '/stop', 'POST'),
    onSuccess: () => void client.invalidateQueries({queryKey: ['messenger-group', groupId]}), onError: e => toast.error(e.message)})
  const work = rows.filter(row => row.id !== current?.id)
  const completed = work.filter(row => row.status === 'completed').length
  const failed = work.filter(row => row.status === 'failed' || row.status === 'stopped').length
  const finish = work.filter(row => terminal.has(row.status)).length
  const percent = work.length ? Math.round(finish / work.length * 100) : current && terminal.has(current.status) ? 100 : 0
  function chooseRoot(id: string) {setSelected(id); setSelectedNode(null); setSelectedAgent(null)}
  return <Dialog open onOpenChange={open => {if (!open) close()}}><DialogContent expandable className='sm:max-w-6xl h-[80dvh] grid-rows-[auto_minmax(0,1fr)]'>
    <DialogHeader><DialogTitle>群任务</DialogTitle><DialogDescription className='sr-only'>任务执行与协作详情</DialogDescription></DialogHeader>
    <div className='grid min-h-0 grid-cols-[minmax(12rem,1fr)_minmax(0,3fr)] gap-3'>
      <ScrollArea className='min-h-0' viewportClassName='p-1.5'><div className='space-y-2'>{query.data?.items.map(t => <Button key={t.id} variant={current?.id === t.id ? 'secondary' : 'outline'} className='h-auto w-full flex-col items-start whitespace-normal' onClick={() => chooseRoot(t.id)}>
        <span>{t.agent_name} <Badge variant='outline'>{taskStatus(t)}</Badge></span><span className='line-clamp-2 text-xs text-muted-foreground'>{t.instruction}</span></Button>)}
        {!query.isPending && !query.data?.items.length && <EmptyView text='暂无结果' />}</div></ScrollArea>
      <ScrollArea className='min-h-0 border-l' viewportClassName='p-2'>{current && <div className='space-y-4'>
        <div className='flex items-center justify-between gap-2'><div className='min-w-0'><div className='font-medium truncate'>{current.agent_name} <Badge variant='outline'>{taskStatus(current)}</Badge></div><div className='text-xs text-muted-foreground'>{current.initiator_name}</div></div>{current.can_stop && !terminal.has(current.status) && <Button variant='outline' size='sm' onClick={() => stop.mutate(current.id)}>停止</Button>}</div>
        <p className='whitespace-pre-wrap text-sm'>{current.instruction}</p>
        <div className='space-y-2'><div className='flex items-center justify-between gap-2 text-sm'><span>任务进度</span><span className='text-muted-foreground'>{work.length ? '完成 ' + completed + '/' + work.length + ' · 失败或停止 ' + failed : taskStatus(current)}</span></div><Progress value={percent} /></div>
        <div className='font-medium text-sm'>任务规划与协作关系</div>
        {graph.board.steps.length > 0 && <Card className='min-w-0 overflow-hidden p-0'><Suspense fallback={<div className='h-96' />}><RelationshipGraph key={current.id} board={graph.board} selectedAgent={selectedAgent} onInspect={index => setSelectedNode(graph.ordered[index]?.id ?? null)} /></Suspense></Card>}
        <div className='flex flex-wrap gap-2'>{Object.entries(graph.board.candidate_names).map(([id, name]) => <Button key={id} size='sm' variant={selectedAgent === id ? 'secondary' : 'outline'} onClick={() => setSelectedAgent(value => value === id ? null : id)}>{name}</Button>)}</div>
        <div className='space-y-2'>{graph.ordered.map(row => <Item key={row.id} size='sm' variant={(selectedNode ?? current.id) === row.id ? 'muted' : 'outline'} asChild>
          <button type='button' className='w-full cursor-pointer text-left' onClick={() => setSelectedNode(row.id)}><Bot /><ItemContent><ItemTitle>{row.agent_name} · {row.title}</ItemTitle><ItemDescription>{row.instruction}</ItemDescription></ItemContent><Badge variant='outline'>{taskStatus(row)}</Badge></button>
        </Item>)}</div>
        <div className='font-medium text-sm'>执行详情{node ? ' · ' + node.agent_name : ''}</div>
        {inspected?.question && <div className='space-y-1 text-sm'>
          <Badge variant='outline'>{taskStatus(inspected)}</Badge>
          <p className='whitespace-pre-wrap break-words'>{inspected.question}</p>
          <p className='text-muted-foreground'>发起者可再次 @{inspected.agent_name} 回复继续任务。{inspected.waiting_until ? '等待截止 ' + formatTableDate(inspected.waiting_until) : ''}</p>
        </div>}
        <RunTrace steps={inspected?.trace ?? []} />
        {inspected?.error && <p className='text-sm text-destructive'>{inspected.error}</p>}{inspected?.answer && <p className='whitespace-pre-wrap break-words text-sm'>{inspected.answer}</p>}
      </div>}</ScrollArea>
    </div>
  </DialogContent></Dialog>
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
        <Table><TableHeader><TableRow><TableHead>名称</TableHead><TableHead>大小</TableHead><TableHead>更新时间</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader>
          <TableBody>{files.data?.items.map(file => <TableRow key={file.id}>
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
        {!files.isPending && !files.data?.items.length && <EmptyView text='暂无结果' />}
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

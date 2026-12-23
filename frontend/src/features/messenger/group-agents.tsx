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
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuCheckboxItem, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Item, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SharePicker, SaveFileDialog, useDebouncedSearch } from './dialogs'
import { InputGroupButton } from '@/components/ui/input-group'
import { TablePagination, useServerTablePage } from '@/components/table-pagination'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { FilePreviewSkeleton } from '@/components/file-preview-feedback'
import { FileTypeIcon } from '@/components/file-type-icon'
import { formatTableDate } from '@/lib/table-date'
import { createRequestId } from '@/features/uploads/upload-api'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import type { Folder as FolderEntry } from './api'
import { RunTrace } from '@/features/chat/run-trace'
import type { RunStep } from '@/features/chat/api'
import { EmptyView } from '@/components/empty-view'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'

const FilePreview = lazy(() => import('@/components/file-preview').then(module => ({default: module.FilePreview})))

type Named = { id: string; name: string; description?: string }
export type GroupAgent = Named & { tags?: string[]; version?: number; provider_id?: string; profile?: string; tools?: string[]; knowledge_bases?: string[]; mcp?: string[]; memory_enabled?: boolean }
type Skill = Named & { source_id?: string }
type Task = { id: string; parent_id?: string | null; root_id: string; agent_name: string; initiator_name: string; instruction: string; status: string; answer?: string; error?: string; trace?: RunStep[]; can_stop: boolean }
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

export function GroupAgentPicker({ agents, selected, onSelect, disabled, onOpen }: {
  agents: GroupAgent[]; selected: string[]; onSelect: (ids: string[]) => void; disabled: boolean; onOpen: () => void
}) {
  return <DropdownMenu onOpenChange={open => {if (open) onOpen()}}>
    <DropdownMenuTrigger asChild><InputGroupButton size='icon-sm' variant='ghost' title='选择智能体' aria-label='选择智能体' disabled={disabled}><Bot /></InputGroupButton></DropdownMenuTrigger>
    <DropdownMenuContent side='top' align='start' className='min-w-40 max-w-72'>
      {agents.map(agent => <DropdownMenuCheckboxItem key={agent.id} checked={selected.includes(agent.id)}
        disabled={!selected.includes(agent.id) && selected.length >= 8} onSelect={event => event.preventDefault()}
        onCheckedChange={checked => onSelect(checked ? [...selected, agent.id] : selected.filter(id => id !== agent.id))}>
        <span className='truncate'>{agent.name}</span>
      </DropdownMenuCheckboxItem>)}
      {!agents.length && <DropdownMenuItem disabled>暂无智能体</DropdownMenuItem>}
    </DropdownMenuContent>
  </DropdownMenu>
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
          <CardHeader className='flex min-w-0 flex-row items-center gap-3 px-5'><div className='flex size-11 shrink-0 items-center justify-center rounded-md border'><Bot className='size-5' /></div><div className='min-w-0 flex-1'><CardTitle className='truncate'>{agent.name}</CardTitle></div>{group.can_manage && <DropdownMenu><DropdownMenuTrigger asChild><Button size='icon-sm' variant='ghost' title='更多'><Ellipsis /></Button></DropdownMenuTrigger><DropdownMenuContent align='end'><DropdownMenuItem onSelect={() => setEditor({groupId: group.id, agent})}>配置</DropdownMenuItem><DropdownMenuSub>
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

const statuses: Record<string, string> = {queued: '等待执行', running: '执行中', completed: '已完成', failed: '失败', stopped: '已停止'}
export function GroupTasks({ groupId, close }: {groupId: string; close: () => void}) {
  const client = useQueryClient()
  const [selected, setSelected] = useState('')
  const query = useQuery({queryKey: ['messenger-group', groupId, 'tasks'], queryFn: () => request<{items: Task[]}>(groupId, '/tasks'), refetchInterval: 2000})
  const current = query.data?.items.find(t => t.id === selected) ?? query.data?.items[0]
  const detail = useQuery({queryKey: ['messenger-group', groupId, 'task', current?.id, current?.status], queryFn: () => request<Task>(groupId, '/tasks/' + current?.id), enabled: !!current, refetchInterval: current && ['queued', 'running'].includes(current.status) ? 2000 : false})
  const stop = useMutation({mutationFn: (id: string) => request(groupId, '/tasks/' + id + '/stop', 'POST'), onSuccess: () => void client.invalidateQueries({queryKey: ['messenger-group', groupId, 'tasks']}), onError: e => toast.error(e.message)})
  return <Dialog open onOpenChange={open => {if (!open) close()}}><DialogContent expandable className='sm:max-w-4xl h-[75dvh] grid-rows-[auto_minmax(0,1fr)]'>
    <DialogHeader><DialogTitle>群任务</DialogTitle><DialogDescription className='sr-only'>任务执行与协作详情</DialogDescription></DialogHeader>
    <div className='grid min-h-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3'>
      <ScrollArea className='min-h-0' viewportClassName='p-1.5'><div className='space-y-2'>{query.data?.items.map(t => <Button key={t.id} variant={current?.id === t.id ? 'secondary' : 'outline'} className='h-auto w-full flex-col items-start whitespace-normal' onClick={() => setSelected(t.id)}><span>{t.agent_name} <Badge variant='outline'>{statuses[t.status]}</Badge></span><span className='line-clamp-2 text-xs text-muted-foreground'>{t.instruction}</span></Button>)}{!query.data?.items.length && <EmptyView text='暂无结果' />}</div></ScrollArea>
      <ScrollArea className='min-h-0 border-l' viewportClassName='p-2'>{current && <div className='space-y-4'>
        <div className='flex items-center justify-between'><div><div className='font-medium'>{current.agent_name}</div><div className='text-xs text-muted-foreground'>{current.initiator_name}</div></div>{current.can_stop && ['queued', 'running'].includes(current.status) && <Button variant='outline' size='sm' onClick={() => stop.mutate(current.id)}>停止</Button>}</div>
        <p className='whitespace-pre-wrap text-sm'>{current.instruction}</p>
        <div className='font-medium text-sm'>协作详情</div>
        {query.data?.items.filter(t => t.root_id === current.root_id).map(t => <Item size='sm' variant='outline' key={t.id}><Bot /><ItemContent><ItemTitle>{t.agent_name}</ItemTitle><ItemDescription>{t.parent_id ? '子任务' : '主任务'} · {t.instruction}</ItemDescription></ItemContent><Badge variant='outline'>{statuses[t.status]}</Badge></Item>)}
        <div className='font-medium text-sm'>执行详情</div>
        <RunTrace steps={detail.data?.trace ?? []} />
        {current.error && <p className='text-sm text-destructive'>{current.error}</p>}{detail.data?.answer && <p className='whitespace-pre-wrap break-words text-sm'>{detail.data.answer}</p>}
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
      {preview && <Dialog open onOpenChange={open => {if (!open) setPreview(null)}}><DialogContent expandable className='sm:max-w-4xl h-[75dvh] grid-rows-[auto_minmax(0,1fr)]'>
        <DialogHeader><DialogTitle className='truncate'>{preview.name}</DialogTitle><DialogDescription className='sr-only'>文件预览</DialogDescription></DialogHeader>
        <div className='min-h-0 min-w-0 overflow-hidden'><Suspense fallback={<FilePreviewSkeleton />}><FilePreview key={preview.id} source={{name: preview.name, size: preview.size ?? 0, url: path(groupId) + '/files/' + preview.id + '/download'}} /></Suspense></div>
      </DialogContent></Dialog>}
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

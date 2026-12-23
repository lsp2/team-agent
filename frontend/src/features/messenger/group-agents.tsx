import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, ChevronLeft, Download, Ellipsis, Folder, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { CardGrid } from '@/components/card-grid'
import { TableRefresh } from '@/components/table-filter'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Item, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { SharePicker } from './dialogs'
import { RunTrace } from '@/features/chat/run-trace'
import type { RunStep } from '@/features/chat/api'
import { EmptyView } from '@/components/empty-view'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'

type Named = { id: string; name: string; description?: string }
export type GroupAgent = Named & { provider_id?: string; profile?: string; tools?: string[]; knowledge_bases?: string[]; mcp?: string[]; memory_enabled?: boolean }
type Skill = Named & { source_id?: string }
type Task = { id: string; parent_id?: string | null; root_id: string; agent_name: string; initiator_name: string; instruction: string; status: string; answer?: string; error?: string; trace?: RunStep[]; can_stop: boolean }
type GroupFile = { id: string; name: string; kind: 'file' | 'folder'; size?: number; parent_id?: string }

function path(id: string) { return '/api/v1/messenger/groups/' + encodeURIComponent(id.replace(/^group:/, '')) }
async function request<T>(id: string, suffix: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path(id) + suffix, { credentials: 'same-origin', method, headers: { Accept: 'application/json', ...(body ? {'Content-Type': 'application/json'} : {}) }, ...(body ? {body: JSON.stringify(body)} : {}) })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new Error(typeof error.detail === 'string' ? error.detail : '请求失败')
  }
  return response.status === 204 ? undefined as T : response.json()
}
export function useGroupAgents(id: string, enabled = true) {
  return useQuery({queryKey: ['messenger-group', id, 'agents'], queryFn: () => request<{items: GroupAgent[]; can_manage: boolean}>(id, '/agents'), enabled, staleTime: 1000})
}
const tools: Named[] = [
  {id: 'platform.files', name: '群文件', description: '浏览、读取、创建和管理群文件'},
  {id: 'office.read', name: 'Office 工具集', description: '读写 Word、Excel 和 PowerPoint'},
  {id: 'knowledge.search', name: '知识库工具', description: '查询已授权的绑定知识库'},
  {id: 'terminal.access', name: '终端', description: '在隔离沙箱执行技能包脚本'},
  {id: 'agents.delegate', name: '子智能体', description: '向同群智能体委派任务'},
  {id: 'skills.manage', name: '技能管理', description: '查询技能、生成并分享群技能'},
]
function Selection({ items, value, change }: { items: Named[]; value: string[]; change: (value: string[]) => void }) {
  return <div className='space-y-2'>{items.length ? items.map(item => <Item key={item.id} variant='outline' size='sm' asChild>
    <label className='cursor-pointer'><Checkbox checked={value.includes(item.id)} onCheckedChange={checked => change(checked ? [...value, item.id] : value.filter(id => id !== item.id))} />
      <ItemContent><ItemTitle>{item.name}</ItemTitle>{item.description && <ItemDescription>{item.description}</ItemDescription>}</ItemContent></label>
  </Item>) : <EmptyView text='暂无结果' />}</div>
}
function GroupAgentEditor({ groupId, agent, close }: {groupId: string; agent?: GroupAgent; close: () => void}) {
  const client = useQueryClient()
  const [name, setName] = useState(agent?.name ?? '')
  const [description, setDescription] = useState(agent?.description ?? '')
  const [profile, setProfile] = useState(agent?.profile ?? '')
  const [memoryEnabled, setMemoryEnabled] = useState(agent?.memory_enabled ?? false)
  const [provider, setProvider] = useState(agent?.provider_id ?? '')
  const [selectedTools, setTools] = useState(agent?.tools ?? [])
  const [libraries, setLibraries] = useState(agent?.knowledge_bases ?? [])
  const [connectors, setConnectors] = useState(agent?.mcp ?? [])
  const options = useQuery({queryKey: ['messenger-group', groupId, 'options', agent?.id], queryFn: () => request<{providers: Named[]; libraries: Named[]; connectors: Named[]}>(groupId, '/options?' + new URLSearchParams({agent_id: agent?.id ?? ''}))})
  const save = useMutation({
    mutationFn: () => request(groupId, '/agents/' + (agent?.id ?? 'new'), 'PUT', {name, description, profile, memory_enabled: memoryEnabled, provider_id: provider, tools: selectedTools, mcp: connectors, knowledge_bases: libraries.filter(id => options.data?.libraries.some(lib => lib.id === id))}),
    onSuccess: () => { void client.invalidateQueries({queryKey: ['messenger-group']}); toast.success('已保存'); close() },
    onError: error => toast.error(error.message),
  })
  return <Sheet open onOpenChange={open => {if (!open) close()}}><SheetContent className='w-full sm:max-w-2xl gap-0'>
    <SheetHeader className='border-b'><SheetTitle>{agent ? '配置群智能体' : '新建群智能体'}</SheetTitle><SheetDescription className='sr-only'>群智能体配置</SheetDescription></SheetHeader>
    <ScrollArea className='min-h-0 flex-1 mx-3 my-3' viewportClassName='p-1.5'><div className='space-y-4'>
      <Field><FieldLabel htmlFor='group-agent-name'>名称<span className='text-destructive'>*</span></FieldLabel><Input id='group-agent-name' value={name} onChange={e => setName(e.target.value)} maxLength={128} /></Field>
      <Field><FieldLabel htmlFor='group-agent-description'>描述</FieldLabel><Textarea id='group-agent-description' value={description} onChange={e => setDescription(e.target.value)} /></Field>
      <Field><FieldLabel>模型供应商<span className='text-destructive'>*</span></FieldLabel><Select value={provider} onValueChange={setProvider}><SelectTrigger className='w-full'><SelectValue placeholder='选择供应商' /></SelectTrigger><SelectContent>{options.data?.providers.map(p => <SelectItem value={p.id} key={p.id}>{p.name}</SelectItem>)}</SelectContent></Select></Field>
      <Field orientation='horizontal'><FieldLabel htmlFor='group-agent-memory'>长期记忆</FieldLabel><Switch id='group-agent-memory' checked={memoryEnabled} onCheckedChange={setMemoryEnabled} /></Field>
      <Field><FieldLabel htmlFor='group-agent-profile'>自定义画像</FieldLabel><Textarea id='group-agent-profile' value={profile} onChange={e => setProfile(e.target.value)} placeholder='在此处写下该智能体必须遵守的原则、工作指导' /></Field>
      <Tabs defaultValue='tools'><TabsList><TabsTrigger value='tools'>工具集</TabsTrigger><TabsTrigger value='connectors'>连接器</TabsTrigger><TabsTrigger value='knowledge'>知识库</TabsTrigger></TabsList>
        <TabsContent value='tools'><Selection items={tools} value={selectedTools} change={setTools} /></TabsContent>
        <TabsContent value='connectors'><Selection items={options.data?.connectors ?? []} value={connectors} change={setConnectors} /></TabsContent>
        <TabsContent value='knowledge'><Selection items={options.data?.libraries ?? []} value={libraries} change={setLibraries} /></TabsContent>
      </Tabs>
    </div></ScrollArea>
    <SheetFooter className='border-t flex-row justify-end'><Button disabled={!name.trim() || !provider || options.isPending || save.isPending} onClick={() => save.mutate()}>保存</Button></SheetFooter>
  </SheetContent></Sheet>
}

export function GroupAgentPicker({ groupId, selected, onSelect, close, connections, allowed, onAllow }: { groupId: string; selected: string[]; onSelect: (ids: string[]) => void; close: () => void; connections: Named[]; allowed: string[]; onAllow: (ids: string[]) => void }) {
  const agents = useGroupAgents(groupId)
  const [search, setSearch] = useState('')
  return <Dialog open onOpenChange={open => {if (!open) close()}}><DialogContent className='max-h-[70dvh] grid-rows-[auto_auto_minmax(0,1fr)_auto]'>
    <DialogHeader><DialogTitle>选择智能体</DialogTitle><DialogDescription className='sr-only'>选择要参与当前任务的智能体</DialogDescription></DialogHeader>
    <Input value={search} onChange={e => setSearch(e.target.value)} placeholder='搜索智能体' />
    <ScrollArea className='min-h-0' viewportClassName='p-1.5'><Selection items={(agents.data?.items ?? []).filter(a => a.name.toLowerCase().includes(search.toLowerCase()))} value={selected} change={ids => onSelect(ids.slice(0, 8))} />{selected.length > 0 && connections.length > 0 && <div className='mt-4 space-y-2'><FieldLabel>本次任务允许使用我的连接器</FieldLabel><Selection items={connections} value={allowed} change={onAllow} /></div>}</ScrollArea>
    <DialogFooter><Button onClick={close}>确定</Button></DialogFooter>
  </DialogContent></Dialog>
}

export function GroupAgentsSection({scope}: {scope: string}) {
  const client = useQueryClient()
  const groups = useQuery({queryKey: ['messenger-group', 'groups', scope], queryFn: () => request<{groups: {id: string; name: string; can_manage: boolean; items: GroupAgent[]}[]}>('', 'agents')})
  const [search, setSearch] = useState('')
  const [editor, setEditor] = useState<{groupId: string; agent?: GroupAgent} | null>(null)
  const [memoryGroup, setMemoryGroup] = useState<string | null>(null)
  const [remove, setRemove] = useState<{groupId: string; agent: GroupAgent} | null>(null)
  const deletion = useMutation({mutationFn: () => request(remove!.groupId, '/agents/' + remove!.agent.id, 'DELETE'),
    onSuccess: () => {setRemove(null); void client.invalidateQueries({queryKey: ['messenger-group']}); toast.success('已删除')}, onError: e => toast.error(e.message)})
  return <>
    <div className='flex items-center gap-2'><Input className='h-8 w-44' value={search} onChange={e => setSearch(e.target.value)} placeholder='搜索名称' /><TableRefresh busy={groups.isFetching} refresh={() => void groups.refetch()} /></div>
    {groups.data?.groups.map(group => {
      const term = search.trim().toLowerCase()
      const rows = group.items.filter(agent => !term || agent.name.toLowerCase().includes(term) || group.name.toLowerCase().includes(term))
      if (term && !rows.length && !group.name.toLowerCase().includes(term)) return null
      return <section key={group.id} className='flex flex-col gap-3'>
        <div className='flex items-center justify-between gap-2 border-b pb-2'><h2 className='font-medium'>{group.name}</h2>{group.can_manage && <div className='flex gap-2'><Button variant='outline' size='sm' onClick={() => setMemoryGroup(group.id)}>群记忆</Button><Button size='sm' onClick={() => setEditor({groupId: group.id})}><Plus />新建智能体</Button></div>}</div>
        {rows.length ? <CardGrid label={group.name}>{rows.map(agent => <Card key={agent.id} role='listitem' className={'w-full min-w-0 gap-4 py-5' + (group.can_manage ? ' cursor-pointer hover:border-ring/40 hover:bg-accent/20 hover:shadow-md' : '')} onClick={event => {if (group.can_manage && !(event.target as HTMLElement).closest('button,[role=menuitem]')) setEditor({groupId: group.id, agent})}}>
          <CardHeader className='flex min-w-0 flex-row items-center gap-3 px-5'><div className='flex size-11 shrink-0 items-center justify-center rounded-md border'><Bot className='size-5' /></div><div className='min-w-0 flex-1'><CardTitle className='truncate'>{agent.name}</CardTitle><Badge variant='outline'>群聊</Badge></div>{group.can_manage && <DropdownMenu><DropdownMenuTrigger asChild><Button size='icon-sm' variant='ghost' title='更多'><Ellipsis /></Button></DropdownMenuTrigger><DropdownMenuContent align='end'><DropdownMenuItem onSelect={() => setEditor({groupId: group.id, agent})}>配置</DropdownMenuItem><DropdownMenuItem variant='destructive' onSelect={() => setRemove({groupId: group.id, agent})}>删除</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}</CardHeader>
          <CardContent className='px-5'><CardDescription className='line-clamp-2 h-10 break-words leading-5'>{agent.description || '无描述'}</CardDescription></CardContent>
        </Card>)}</CardGrid> : <EmptyView text='暂无结果' />}
      </section>
    })}
    {!groups.isPending && !groups.data?.groups.length && <EmptyView text='暂无结果' />}
    {editor && <GroupAgentEditor groupId={editor.groupId} agent={editor.agent} close={() => setEditor(null)} />}
    {memoryGroup && <GroupMemoryManagement groupId={memoryGroup} close={() => setMemoryGroup(null)} />}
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
  const hubSkills = useQuery({queryKey: ['messenger-group', groupId, 'hub', search], queryFn: () => request<{items: Skill[]}>(groupId, '/skills?' + new URLSearchParams({hub: 'true', q: search})), enabled: hub && !!agents.data?.can_manage})
  const change = useMutation({mutationFn: ({id, method}: {id: string; method: string}) => request(groupId, '/skills/' + id, method),
    onSuccess: () => {setRemove(null); void client.invalidateQueries({queryKey: ['messenger-group', groupId, 'skills']}); toast.success('操作成功')}, onError: e => toast.error(e.message)})
  const rows = hub ? hubSkills.data?.items ?? [] : (skills.data?.items ?? []).filter(s => s.name.toLowerCase().includes(search.toLowerCase()))
  return <Dialog open onOpenChange={open => {if (!open) close()}}><DialogContent expandable className='sm:max-w-3xl h-[75dvh] grid-rows-[auto_auto_minmax(0,1fr)]'>
    <DialogHeader><DialogTitle>群技能</DialogTitle><DialogDescription className='sr-only'>群智能体共享技能库</DialogDescription></DialogHeader>
    <div className='flex items-center gap-2'><Input value={search} onChange={e => setSearch(e.target.value)} placeholder='搜索技能' />{agents.data?.can_manage && <Button variant='outline' size='sm' onClick={() => {setHub(!hub); setSearch('')}}>{hub ? '返回群技能库' : '从 SkillHub 添加'}</Button>}</div>
    <ScrollArea className='min-h-0' viewportClassName='p-1.5'><div className='space-y-2'>{rows.map(skill => <Item key={skill.id} variant='outline' size='sm'><ItemContent><ItemTitle>{skill.name}</ItemTitle><ItemDescription>{skill.description || '无描述'}</ItemDescription></ItemContent>
      {agents.data?.can_manage && <ItemActions>{hub ? <Button size='sm' variant='outline' disabled={change.isPending || skills.data?.items.some(s => s.source_id === skill.id)} onClick={() => change.mutate({id: skill.id, method: 'POST'})}>{skills.data?.items.some(s => s.source_id === skill.id) ? '已在库中' : '添加'}</Button> : <Button size='icon-sm' variant='destructive' onClick={() => setRemove(skill)} title='删除'><Trash2 /></Button>}</ItemActions>}</Item>)}{!rows.length && <EmptyView text='暂无结果' />}</div></ScrollArea>
    <AlertDialog open={!!remove} onOpenChange={open => {if (!open) setRemove(null)}}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除{remove?.name}？</AlertDialogTitle><AlertDialogDescription>群智能体将无法继续使用该技能。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={() => remove && change.mutate({id: remove.id, method: 'DELETE'})}>删除</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </DialogContent></Dialog>
}

function GroupMemoryManagement({groupId, close}: {groupId: string; close: () => void}) {
  const client = useQueryClient()
  const agents = useGroupAgents(groupId)
  const [memory, setMemory] = useState('')
  const [memoryScope, setMemoryScope] = useState('group')
  const memoryQuery = useQuery({queryKey: ['messenger-group', groupId, 'memory'], queryFn: () => request<{items: {id: string; content: string; agent_id?: string}[]}>(groupId, '/memory')})
  const refresh = () => void client.invalidateQueries({queryKey: ['messenger-group', groupId, 'memory']})
  const save = useMutation({mutationFn: () => request(groupId, '/memory', 'POST', {content: memory, agent_id: memoryScope === 'group' ? null : memoryScope}), onSuccess: () => {setMemory(''); refresh(); toast.success('已保存')}, onError: e => toast.error(e.message)})
  const remove = useMutation({mutationFn: (id: string) => request(groupId, '/memory/' + id, 'DELETE'), onSuccess: refresh, onError: e => toast.error(e.message)})
  return <Dialog open onOpenChange={open => {if (!open) close()}}><DialogContent className='sm:max-w-2xl max-h-[80dvh] grid-rows-[auto_auto_minmax(0,1fr)]'>
    <DialogHeader><DialogTitle>群记忆</DialogTitle><DialogDescription className='sr-only'>群共享及智能体独立记忆</DialogDescription></DialogHeader>
    <div className='flex gap-2'><Select value={memoryScope} onValueChange={setMemoryScope}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value='group'>群共享</SelectItem>{agents.data?.items.map(agent => <SelectItem key={agent.id} value={agent.id}>{agent.name}</SelectItem>)}</SelectContent></Select><Input value={memory} onChange={e => setMemory(e.target.value)} placeholder='输入规则或工作经验' /><Button disabled={!memory.trim() || save.isPending} onClick={() => save.mutate()}>添加</Button></div>
    <ScrollArea className='min-h-0' viewportClassName='p-1.5'><div className='space-y-2'>{memoryQuery.data?.items.map(item => <Item key={item.id} size='sm' variant='outline'><ItemContent><ItemTitle>{item.agent_id ? agents.data?.items.find(a => a.id === item.agent_id)?.name : '群共享'}</ItemTitle><ItemDescription className='whitespace-pre-wrap'>{item.content}</ItemDescription></ItemContent><ItemActions><Button variant='destructive' size='icon-sm' title='删除' onClick={() => remove.mutate(item.id)}><Trash2 /></Button></ItemActions></Item>)}{!memoryQuery.data?.items.length && <EmptyView text='暂无结果' />}</div></ScrollArea>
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

export function GroupFiles({ groupId, scope, canReadFiles, close }: {groupId: string; scope: string; canReadFiles: boolean; close: () => void}) {
  const client = useQueryClient()
  const agents = useGroupAgents(groupId)
  const [importing, setImporting] = useState(false)
  const [creating, setCreating] = useState(false)
  const [rename, setRename] = useState<GroupFile | null>(null)
  const [pendingDelete, setPendingDelete] = useState<GroupFile | null>(null)
  const [name, setName] = useState('')
  const [parents, setParents] = useState<GroupFile[]>([])
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const parent = parents[parents.length - 1]
  const files = useQuery({queryKey: ['messenger-group', groupId, 'files', parent?.id, q, offset], queryFn: () => request<{items: GroupFile[]; next_offset: number | null}>(groupId, '/files?' + new URLSearchParams({parent_id: parent?.id ?? '', q, offset: String(offset)}))})
  const change = useMutation({mutationFn: ({suffix, body}: {suffix: string; body: unknown}) => request(groupId, suffix, 'POST', body), onSuccess: () => {
    setImporting(false); setCreating(false); setRename(null); setPendingDelete(null); toast.success('操作成功')
    void client.invalidateQueries({queryKey: ['messenger-group', groupId, 'files']})
  }, onError: e => toast.error(e.message)})
  return <Dialog open onOpenChange={open => {if (!open) close()}}><DialogContent expandable className='sm:max-w-3xl h-[75dvh] grid-rows-[auto_auto_minmax(0,1fr)_auto]'>
    <DialogHeader><DialogTitle>群文件</DialogTitle><DialogDescription className='sr-only'>浏览群工作空间</DialogDescription></DialogHeader>
    <div className='flex items-center gap-2'><Button variant='outline' size='icon-sm' disabled={!parents.length} onClick={() => {setParents(items => items.slice(0, -1)); setOffset(0)}}><ChevronLeft /></Button><span className='truncate text-sm'>{parents.map(p => p.name).join(' / ') || '根目录'}</span><Input className='ml-auto max-w-48' placeholder='搜索文件' value={q} onChange={e => {setQ(e.target.value); setOffset(0)}} />{canReadFiles && <Button variant='outline' size='sm' onClick={() => setImporting(true)}><Plus />添加文件</Button>}{agents.data?.can_manage && <Button variant='outline' size='sm' onClick={() => {setName(''); setCreating(true)}}>新建文件夹</Button>}</div>
    <ScrollArea className='min-h-0' viewportClassName='p-1.5'><div className='space-y-2'>{files.data?.items.map(file => <Item key={file.id} size='sm' variant='outline'><Folder /><ItemContent><ItemTitle>{file.kind === 'folder' ? <Button variant='link' className='h-auto p-0' onClick={() => {setParents(items => [...items, file]); setQ(''); setOffset(0)}}>{file.name}</Button> : file.name}</ItemTitle></ItemContent><ItemActions>{file.kind === 'file' && <Button variant='outline' size='icon-sm' asChild><a href={path(groupId) + '/files/' + file.id + '/download'} download title='下载'><Download /></a></Button>}{agents.data?.can_manage && <><Button variant='outline' size='sm' onClick={() => {setName(file.name); setRename(file)}}>重命名</Button><Button variant='destructive' size='icon-sm' title='删除' onClick={() => setPendingDelete(file)}><Trash2 /></Button></>}</ItemActions></Item>)}{!files.data?.items.length && <EmptyView text='暂无结果' />}</div></ScrollArea>
    {importing && <SharePicker scope={scope} kinds={['file']} title='添加个人网盘文件' action='添加' pending={change.isPending} close={() => setImporting(false)} onSend={share => change.mutate({suffix: '/files/import', body: {entry_id: share.resource_id, parent_id: parent?.id ?? ''}})} />}
    {(creating || rename) && <Dialog open onOpenChange={open => {if (!open) {setCreating(false); setRename(null)}}}><DialogContent><DialogHeader><DialogTitle>{creating ? '新建文件夹' : '重命名'}</DialogTitle><DialogDescription className='sr-only'>输入名称</DialogDescription></DialogHeader><Input value={name} onChange={e => setName(e.target.value)} /><DialogFooter><Button disabled={!name.trim() || change.isPending} onClick={() => change.mutate({suffix: '/files/operate', body: creating ? {action: 'mkdir', name, parent_id: parent?.id ?? null} : {action: 'rename', name, entry_id: rename?.id}})}>保存</Button></DialogFooter></DialogContent></Dialog>}
    <AlertDialog open={!!pendingDelete} onOpenChange={open => {if (!open) setPendingDelete(null)}}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除{pendingDelete?.name}？</AlertDialogTitle><AlertDialogDescription>目录内所有文件也将被删除。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={() => pendingDelete && change.mutate({suffix: '/files/operate', body: {action: 'delete', ids: [pendingDelete.id]}})}>删除</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
        <DialogFooter><Button variant='outline' size='sm' disabled={!offset} onClick={() => setOffset(n => Math.max(0, n - 200))}>上一页</Button><Button variant='outline' size='sm' disabled={files.data?.next_offset == null} onClick={() => setOffset(files.data?.next_offset ?? 0)}>下一页</Button></DialogFooter>
  </DialogContent></Dialog>
}

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { EmptyView } from '@/components/empty-view'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { libraryPath, request, type Delivery, type Grant, type KnowledgeGraph, type Library, type SearchHit, searchLibraries } from './api'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const enc = encodeURIComponent
const report = (title: string, failure: unknown) => toast.error(title, { description: failure instanceof Error ? failure.message : '请重试。' })

export function SearchPanel({ libraryId }: { libraryId?: string }) {
  const [query, setQuery] = useState('')
  const [global, setGlobal] = useState(!libraryId)
  const [hits, setHits] = useState<SearchHit[]>([])
  const [partial, setPartial] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle')
  const form = useRef<HTMLFormElement>(null)
  async function submit(event: FormEvent) {
    event.preventDefault(); setPhase('loading')
    try {
      const result = await searchLibraries(query, global ? undefined : libraryId)
      setHits(result.items); setPartial(Boolean(result.partial)); setPhase('done')
    } catch (failure) { setPhase('failed'); report('检索失败，请重试。', failure) }
  }
  return <section className='space-y-4 pt-3'>
    <p className='text-sm text-muted-foreground'>{libraryId ? '可切换为全局检索；全局结果只含获权资料库。' : '全局检索只包含当前账号获权的资料库。'}</p>
    <form ref={form} className='flex flex-wrap items-center gap-2' onSubmit={submit}>
      <Input aria-label='检索词' placeholder={libraryId && !global ? '输入库内检索词' : '输入全局检索词'} value={query} onChange={(event) => setQuery(event.target.value)} required />
      {libraryId && <label className='flex items-center gap-2 px-2 text-sm'><input type='checkbox' checked={global} onChange={(event) => setGlobal(event.target.checked)} />全局检索</label>}
      <Button disabled={phase === 'loading'}>{phase === 'loading' ? '检索中…' : '检索'}</Button>
      {phase === 'failed' && <Button type='button' variant='outline' onClick={() => form.current?.requestSubmit()}>重试</Button>}
    </form>
    {partial && <p className='text-xs text-muted-foreground'>部分文档正在建立索引，当前仅检索已完成的文档。</p>}
    {hits.length ? <ScrollArea viewportClassName='!h-auto max-h-[28rem]'><Table><TableHeader><TableRow><TableHead>文档</TableHead><TableHead>命中片段</TableHead><TableHead>得分</TableHead></TableRow></TableHeader><TableBody>{hits.map((hit, index) => <TableRow key={hit.document_id + '-' + index}><TableCell>{hit.document_name ?? hit.document_id}</TableCell><TableCell className='max-w-[50rem] whitespace-normal'>{hit.text}</TableCell><TableCell className='tabular-nums'>{hit.score.toFixed(3)}</TableCell></TableRow>)}</TableBody></Table></ScrollArea> : phase === 'done' ? <EmptyView text='没有命中内容' /> : null}
  </section>
}

export function GraphPanel({ libraryId }: { libraryId: string }) {
  const [graph, setGraph] = useState<KnowledgeGraph>()
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  async function load() {
    setFailed(false); setLoading(true)
    try { setGraph(await request<KnowledgeGraph>(libraryPath(libraryId) + '/graph')) }
    catch (failure) { setFailed(true); report('图谱数据加载失败，请重试。', failure) }
    finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [libraryId])
  return <section className='space-y-3 pt-3'>
    {graph && <Badge variant='secondary'>{graph.configured ? '图谱服务已配置' : '图谱服务未配置'}</Badge>}
    <p className='text-sm text-muted-foreground'>未配置图谱服务时展示目录与文档的包含关系。</p>
    {failed && <Button size='sm' variant='outline' onClick={() => void load()}>重试</Button>}
    {loading ? <p role='status' className='text-sm text-muted-foreground'>正在加载图谱…</p> : graph?.nodes.length ? <div className='grid gap-3 md:grid-cols-2'>
      <Table><TableHeader><TableRow><TableHead>节点</TableHead><TableHead>类型</TableHead></TableRow></TableHeader><TableBody>{graph.nodes.map((node) => <TableRow key={node.id}><TableCell>{node.name}</TableCell><TableCell>{node.type === 'folder' ? '目录' : '文档'}</TableCell></TableRow>)}</TableBody></Table>
      <Table><TableHeader><TableRow><TableHead>来源</TableHead><TableHead>关系</TableHead><TableHead>目标</TableHead></TableRow></TableHeader><TableBody>{graph.edges.map((edge, index) => <TableRow key={edge.from + edge.to + index}><TableCell>{graph.nodes.find((node) => node.id === edge.from)?.name || edge.from}</TableCell><TableCell>{edge.relation}</TableCell><TableCell>{graph.nodes.find((node) => node.id === edge.to)?.name || edge.to}</TableCell></TableRow>)}</TableBody></Table>
    </div> : graph ? <EmptyView text='暂无图谱节点' /> : null}
  </section>
}

export function GrantsPanel({ library }: { library: Library }) {
  const [items, setItems] = useState<Grant[]>([])
  const [subjectType, setSubjectType] = useState<'user' | 'agent'>('user')
  const [subjectId, setSubjectId] = useState('')
  const [permission, setPermission] = useState<Grant['permission']>('read')
  const [expiry, setExpiry] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [adding, setAdding] = useState(false)
  const refresh = async () => {
    setFailed(false); setLoading(true)
    try { setItems((await request<{ items: Grant[] }>(libraryPath(library.id) + '/grants')).items) }
    catch (failure) { setFailed(true); report('授权列表加载失败，请重试。', failure) }
    finally { setLoading(false) }
  }
  useEffect(() => { void refresh() }, [library.id])
  async function add(event: FormEvent) {
    event.preventDefault(); setAdding(true)
    try {
      await request(libraryPath(library.id) + '/grants', { method: 'PUT', body: JSON.stringify({ subject_type: subjectType, subject_id: subjectId, permission, expires_at: expiry ? new Date(expiry).toISOString() : null }) })
      setSubjectId(''); setExpiry(''); setDialogOpen(false); toast.success('授权已保存'); await refresh()
    } catch (failure) { report('添加授权失败，请检查输入后重试。', failure) }
    finally { setAdding(false) }
  }
  async function revoke(grant: Grant) {
    try { await request(libraryPath(library.id) + '/grants/' + grant.subject_type + '/' + enc(grant.subject_id), { method: 'DELETE' }); await refresh() }
    catch (failure) { report('撤销授权失败，请重试。', failure) }
  }
  if (library.access !== 'manage') return <EmptyView text='只有资料库管理员可以管理授权。' />
  return <section className='space-y-4 pt-3'>
    <div className='flex flex-wrap items-center justify-between gap-2'><p className='text-sm text-muted-foreground'>授权用户或智能体读取、读写或管理资料库，可设置到期时间。</p><Button onClick={() => setDialogOpen(true)}>添加授权</Button></div>
    {failed && <Button size='sm' variant='outline' onClick={() => void refresh()}>重试加载授权</Button>}
    {loading ? <p role='status' className='text-sm text-muted-foreground'>正在加载授权…</p> : items.length ? <Table><TableHeader><TableRow><TableHead>主体</TableHead><TableHead>权限</TableHead><TableHead>到期时间</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader><TableBody>{items.map((grant) => <TableRow key={grant.subject_type + ':' + grant.subject_id}><TableCell>{grant.subject_type === 'user' ? '用户' : '智能体'} · {grant.subject_id}</TableCell><TableCell>{grant.permission}</TableCell><TableCell>{grant.expires_at ? new Date(grant.expires_at).toLocaleString() : '永久'}</TableCell><TableCell className='text-right'><Button variant='outline' size='sm' onClick={() => void revoke(grant)}>撤销授权</Button></TableCell></TableRow>)}</TableBody></Table> : !failed ? <EmptyView text='暂无授权记录' /> : null}
    <Dialog open={dialogOpen} onOpenChange={setDialogOpen}><DialogContent><DialogHeader><DialogTitle>添加授权</DialogTitle><DialogDescription>到期时间按所选时区转换为 UTC 保存。</DialogDescription></DialogHeader>
      <form id='add-library-grant' className='grid gap-3' onSubmit={add}>
        <label className='grid gap-1 text-sm'>授权对象<Select value={subjectType} onValueChange={(value) => setSubjectType(value as 'user' | 'agent')}><SelectTrigger className='h-9 rounded-md border bg-background px-3'><SelectValue/></SelectTrigger><SelectContent><SelectItem value='user'>用户</SelectItem><SelectItem value='agent'>智能体</SelectItem></SelectContent></Select></label>
        <label className='grid gap-1 text-sm'>对象 ID<Input placeholder='同租户用户或智能体 ID' value={subjectId} onChange={(event) => setSubjectId(event.target.value)} required /></label>
        <label className='grid gap-1 text-sm'>权限<Select value={permission} onValueChange={(value) => setPermission(value as Grant['permission'])}><SelectTrigger className='h-9 rounded-md border bg-background px-3'><SelectValue/></SelectTrigger><SelectContent><SelectItem value='read'>读取</SelectItem><SelectItem value='write'>读写</SelectItem><SelectItem value='manage'>管理</SelectItem></SelectContent></Select></label>
        <label className='grid gap-1 text-sm'>到期时间<Input type='datetime-local' value={expiry} onChange={(event) => setExpiry(event.target.value)} /></label>
      </form>
      <DialogFooter><Button variant='outline' onClick={() => setDialogOpen(false)}>取消</Button><Button type='submit' form='add-library-grant' disabled={adding}>{adding ? '保存中…' : '添加授权'}</Button></DialogFooter>
    </DialogContent></Dialog>
  </section>
}

export function SyncPanel({ library }: { library: Library }) {
  const [status, setStatus] = useState<{ sync_configured: boolean; destination_configured: boolean; destination: string | null }>()
  const [destination, setDestination] = useState('')
  const [items, setItems] = useState<Delivery[]>([])
  const [documents, setDocuments] = useState<{ id: string; name: string }[]>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [savingTarget, setSavingTarget] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const refresh = async () => {
    setLoadFailed(false); setLoading(true)
    try {
      const [services, jobs, docs] = await Promise.all([
        request<{ sync_configured: boolean; destination_configured: boolean; destination: string | null }>(libraryPath(library.id) + '/service-status'),
        request<{ items: Delivery[] }>(libraryPath(library.id) + '/deliveries'),
        request<{ items: { id: string; name: string }[] }>(libraryPath(library.id) + '/documents'),
      ])
      setStatus(services); setDestination(services.destination || ''); setItems(jobs.items); setDocuments(docs.items)
    } catch (failure) { setLoadFailed(true); report('资料同步状态加载失败，请重试。', failure) }
    finally { setLoading(false) }
  }
  useEffect(() => { void refresh() }, [library.id])
  async function setTarget(event: FormEvent) {
    event.preventDefault(); setSavingTarget(true)
    try { await request(libraryPath(library.id) + '/sync-target', { method: 'PUT', body: JSON.stringify({ destination }) }); setDialogOpen(false); toast.success('同步目标已保存'); await refresh() }
    catch (failure) { report('保存同步目标失败，请重试。', failure) }
    finally { setSavingTarget(false) }
  }
  async function resync(documentId: string) {
    try { await request(libraryPath(library.id) + '/documents/' + enc(documentId) + '/sync', { method: 'POST' }); toast.success('已加入投递队列'); await refresh() }
    catch (failure) { report('创建重同步任务失败，请重试。', failure) }
  }
  async function retry(job: Delivery) {
    try { await request(libraryPath(library.id) + '/deliveries/' + enc(job.id) + '/retry', { method: 'POST' }); await refresh() }
    catch (failure) { report('重试投递失败，请重试。', failure) }
  }
  return <section className='space-y-4 pt-3'>
    <div className='flex flex-wrap items-center gap-2'><Badge variant='secondary'>{status ? (status.sync_configured ? '资料投递服务已配置' : '连接器资料投递服务未配置') : '正在检查资料投递服务…'}</Badge><Badge variant='outline'>{status ? (status.destination_configured ? '目标已保存' : '未设置目标') : '检查目标状态…'}</Badge></div>
    <p className='text-sm text-muted-foreground'>连接器当前暂停。上传和手动重同步会创建持久队列任务；服务接入后由投递适配器继续处理。</p>
    {loadFailed && <Button size='sm' variant='outline' onClick={() => void refresh()}>重试加载</Button>}
    {library.access === 'manage' && <Button variant='outline' onClick={() => setDialogOpen(true)}>设置同步目标</Button>}
    {library.access !== 'read' && <div className='space-y-2'><h3 className='text-sm font-semibold'>重新同步资料</h3>{documents.map((doc) => <div key={doc.id} className='flex items-center gap-2 rounded-md border px-3 py-2 text-sm'><span className='min-w-0 flex-1 truncate'>{doc.name}</span><Button size='sm' variant='outline' onClick={() => void resync(doc.id)}>重新同步</Button></div>)}</div>}
    {loading ? <p role='status' className='text-sm text-muted-foreground'>正在加载投递任务…</p> : items.length ? <Table><TableHeader><TableRow><TableHead>文档</TableHead><TableHead>状态</TableHead><TableHead>尝试次数</TableHead><TableHead>目标</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader><TableBody>{items.map((job) => <TableRow key={job.id}><TableCell>{documents.find((doc) => doc.id === job.document_id)?.name || job.document_id}</TableCell><TableCell>{job.status === 'waiting' ? '排队中' : job.status === 'sent' ? '已投递' : job.status === 'failed' ? '失败' : job.status}</TableCell><TableCell>{job.attempts}</TableCell><TableCell>{job.destination}</TableCell><TableCell className='text-right'>{job.status === 'failed' && library.access !== 'read' && <Button size='sm' variant='outline' onClick={() => void retry(job)}>重试</Button>}</TableCell></TableRow>)}</TableBody></Table> : !loadFailed ? <EmptyView text='暂无投递任务' /> : null}
    <Dialog open={dialogOpen} onOpenChange={setDialogOpen}><DialogContent><DialogHeader><DialogTitle>设置同步目标</DialogTitle><DialogDescription>该目标会存入队列；当前连接器服务未接入。</DialogDescription></DialogHeader>
      <form id='sync-target-form' onSubmit={setTarget}><Input aria-label='目标标识' placeholder='工作区或连接器目标标识' value={destination} onChange={(event) => setDestination(event.target.value)} required /></form>
      <DialogFooter><Button variant='outline' onClick={() => setDialogOpen(false)}>取消</Button><Button type='submit' form='sync-target-form' disabled={savingTarget}>{savingTarget ? '保存中…' : '保存目标'}</Button></DialogFooter>
    </DialogContent></Dialog>
  </section>
}

export function SettingsPanel({ library, onSaved, onDeleted }: { library: Library; onSaved: (library: Library) => void; onDeleted: () => void }) {
  const [name, setName] = useState(library.name)
  const [description, setDescription] = useState(library.description)
  const [connection, setConnection] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  useEffect(() => { setName(library.name); setDescription(library.description) }, [library.id, library.name, library.description])
  async function save(event: FormEvent) {
    event.preventDefault()
    try {
      const updated = await request<Library>(libraryPath(library.id), { method: 'PUT', body: JSON.stringify({ name, description }) })
      onSaved(updated); toast.success('资料库设置已保存')
    } catch (failure) { report('保存设置失败，请重试。', failure) }
  }
  async function checkConnection() {
    setConnection('正在检查…')
    try {
      const result = await request<{ status: string; message: string }>(libraryPath(library.id) + '/connection-check')
      setConnection(result.message)
    } catch (failure) { setConnection('暂时无法连接，请重试。'); report('连接检测失败，请重试。', failure) }
  }
  async function remove() {
    try { await request(libraryPath(library.id), { method: 'DELETE' }) } catch (failure) { report('删除资料库失败，请重试。', failure); throw failure }
    onDeleted()
  }
  return <section className='space-y-4 pt-3'>
    <form className='grid max-w-2xl gap-3 rounded-lg border p-4' onSubmit={save}>
      <label className='grid gap-1 text-sm'>名称<Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={128} disabled={library.access !== 'manage'} /></label>
      <label className='grid gap-1 text-sm'>描述<Input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} disabled={library.access !== 'manage'} /></label>
      <Button className='w-fit' disabled={library.access !== 'manage'}>保存名称和描述</Button>
    </form>
    <dl className='divide-y rounded-md border px-3'>
      <Row label='可见性' value={library.visibility === 'private' ? '私有' : library.visibility === 'shared' ? '授权共享' : '租户可见'} />
      <Row label='状态' value={library.status} />
      <Row label='创建时间' value={new Date(library.created_at).toLocaleString()} />
      <Row label='更新时间' value={new Date(library.updated_at).toLocaleString()} />
    </dl>
    <div className='flex flex-wrap items-center gap-3'>
      <Button variant='outline' onClick={() => void checkConnection()}>检查 BM25 索引</Button>
      {connection && <span role='status' className='text-sm text-muted-foreground'>{connection}</span>}
      {library.access === 'manage' && <Button variant='destructive' onClick={() => setConfirmDelete(true)}>删除资料库</Button>}
    </div>
    {confirmDelete && <DeleteConfirmation title='删除资料库' name={library.name} consequence='目录与资料库索引也会删除。' close={() => setConfirmDelete(false)} remove={remove} />}
  </section>
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className='flex justify-between gap-3 py-2 text-sm'><dt>{label}</dt><dd className='text-muted-foreground'>{value}</dd></div>
}


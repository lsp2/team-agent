import { useQuery } from '@tanstack/react-query'
import { TablePagination, TABLE_PAGE_SIZE, tablePageCount, useLocalTablePage, useServerTablePage } from '@/components/table-pagination'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { formatTableDate } from '@/lib/table-date'
import { useEffect, useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field, FieldLabel } from '@/components/ui/field'
import { ScrollArea } from '@/components/ui/scroll-area'
import { RequiredMark } from '@/components/required-mark'
import { GrantSubjectPicker } from './grant-subject-picker'
import { EmptyView } from '@/components/empty-view'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { libraryPath, libraryPermissionLabels, request, type Grant, type GrantSubject, type GrantSubjectType, type KnowledgeGraph, type Library } from './api'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const enc = encodeURIComponent
const report = (title: string, failure: unknown) => toast.error(title, { description: failure instanceof Error ? failure.message : '请重试。' })

export function GraphPanel({ libraryId }: { libraryId: string }) {
  const [nodeType, setNodeType] = useState('all')
  const [relation, setRelation] = useState('all')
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
  const relationOptions = Object.fromEntries([...new Set(graph?.edges.map(edge => edge.relation) ?? [])]
    .map(value => ['relation:' + value, value === 'contains' ? '包含' : value]))
  const nodes = (graph?.nodes ?? []).filter(node => nodeType === 'all' || node.type === nodeType)
  const edges = (graph?.edges ?? []).filter(edge => relation === 'all' || 'relation:' + edge.relation === relation)
  const nodePage = useLocalTablePage(nodes, libraryId + nodeType)
  const edgePage = useLocalTablePage(edges, libraryId + relation)
  return <section className='space-y-3 pt-3'>
    {graph && <Badge variant='outline'>{graph.configured ? '图谱服务已配置' : '图谱服务未配置'}</Badge>}
    <p className='text-sm text-muted-foreground'>未配置图谱服务时展示目录与文档的包含关系。</p>
    <div className='flex flex-wrap items-center gap-2'>
      <TableFilter label='图谱节点类型' allLabel='全部节点类型' options={{ folder: '目录', document: '文档' }} value={nodeType} onChange={setNodeType} />
      <TableFilter label='图谱关系类型' allLabel='全部关系类型' options={relationOptions} value={relation} onChange={setRelation} />
      <TableRefresh busy={loading} refresh={() => void load()} />
    </div>
    {failed && <p role='status' className='text-sm text-muted-foreground'>暂无可用的图谱数据。</p>}
    {loading ? <p role='status' className='text-sm text-muted-foreground'>正在加载图谱…</p> : graph?.nodes.length ? <div className='grid gap-3 md:grid-cols-2'>
      <div><Table><TableHeader><TableRow><TableHead>节点</TableHead><TableHead>类型</TableHead></TableRow></TableHeader><TableBody>{nodePage.rows.map((node) => <TableRow key={node.id}><TableCell>{node.name}</TableCell><TableCell>{node.type === 'folder' ? '目录' : '文档'}</TableCell></TableRow>)}</TableBody></Table><TablePagination {...nodePage.pagination} /></div>
      <div><Table><TableHeader><TableRow><TableHead>来源</TableHead><TableHead>关系</TableHead><TableHead>目标</TableHead></TableRow></TableHeader><TableBody>{edgePage.rows.map((edge, index) => <TableRow key={edge.from + edge.to + index}><TableCell>{graph.nodes.find((node) => node.id === edge.from)?.name || edge.from}</TableCell><TableCell>{relationOptions['relation:' + edge.relation]}</TableCell><TableCell>{graph.nodes.find((node) => node.id === edge.to)?.name || edge.to}</TableCell></TableRow>)}</TableBody></Table><TablePagination {...edgePage.pagination} /></div>
    </div> : graph ? <EmptyView text='暂无图谱节点' /> : null}
  </section>
}

export function GrantsPanel({ library }: { library: Library }) {
  const [subjectFilter, setSubjectFilter] = useState('all')
  const [permissionFilter, setPermissionFilter] = useState('all')
  const [expiryFilter, setExpiryFilter] = useState('all')
  const paging = useServerTablePage(JSON.stringify([library.id, subjectFilter, permissionFilter, expiryFilter]))
  const params = new URLSearchParams({ offset: String(paging.offset), limit: String(TABLE_PAGE_SIZE) })
  if (subjectFilter !== 'all') params.set('subject', subjectFilter)
  if (permissionFilter !== 'all') params.set('permission', permissionFilter)
  if (expiryFilter !== 'all') params.set('expiry', expiryFilter)
  const requestKey = params.toString()
  const formId = useId()
  const [subjectType, setSubjectType] = useState<GrantSubjectType>('user')
  const [subject, setSubject] = useState<GrantSubject | null>(null)
  const [permission, setPermission] = useState<Grant['permission']>('read')
  const [expiry, setExpiry] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const grants = useQuery({
    queryKey: ['knowledge-library-grants', library.id, requestKey],
    queryFn: ({ signal }) => request<{ items: Grant[]; total: number }>(libraryPath(library.id) + '/grants?' + requestKey, { signal }),
    enabled: library.access === 'manage',
  })
  const { items = [], total = 0 } = grants.data ?? {}
  const { refetch: refresh, isFetching: loading, isError: failed } = grants
  async function add(event: FormEvent) {
    event.preventDefault()
    if (!subject || adding) return
    setAdding(true)
    try {
      await request(libraryPath(library.id) + '/grants', {
        method: 'PUT',
        body: JSON.stringify({ subject_type: subjectType, subject_id: subject.id, permission, expires_at: expiry ? new Date(expiry).toISOString() : null }),
      })
      setDialogOpen(false); toast.success('授权已保存'); await refresh()
    } catch (failure) { report('添加授权失败，请检查输入后重试。', failure) }
    finally { setAdding(false) }
  }
  function openGrantForm() {
    setSubjectType('user')
    setSubject(null)
    setPermission('read')
    setExpiry('')
    setDialogOpen(true)
  }
  async function revoke(grant: Grant) {
    try { await request(libraryPath(library.id) + '/grants/' + grant.subject_type + '/' + enc(grant.subject_id), { method: 'DELETE' }); await refresh() }
    catch (failure) { report('撤销授权失败，请重试。', failure) }
  }
  if (library.access !== 'manage') return <EmptyView text='只有知识库管理员可以管理授权。' />
  return <section className='space-y-4 pt-3'>
    <div className='flex flex-wrap items-center justify-between gap-2'>
      <p className='text-sm text-muted-foreground'>{library.visibility === 'private'
        ? '知识库共享后可添加授权。' : '为用户或智能体分配读取、读写或管理权限。'}</p>
      <Button disabled={library.visibility === 'private'} onClick={openGrantForm}>添加授权</Button>
    </div>
    <div className='flex flex-wrap items-center gap-2'>
      <TableFilter label='授权主体' allLabel='全部主体' options={{ user: '用户', agent: '智能体' }} value={subjectFilter} onChange={setSubjectFilter} />
      <TableFilter label='授权权限' allLabel='全部权限' options={libraryPermissionLabels} value={permissionFilter} onChange={setPermissionFilter} />
      <TableFilter label='授权有效期' allLabel='全部有效期' options={{ permanent: '永久', valid: '未到期', expired: '已到期' }} value={expiryFilter} onChange={setExpiryFilter} />
      <TableRefresh busy={loading} refresh={() => void refresh()} />
    </div>
    {loading ? <p role='status' className='text-sm text-muted-foreground'>正在加载授权…</p> : items.length ? <Table><TableHeader><TableRow><TableHead>主体</TableHead><TableHead>权限</TableHead><TableHead>到期时间</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader><TableBody>{items.map((grant) => <TableRow key={grant.subject_type + ':' + grant.subject_id}><TableCell>{grant.subject_type === 'user' ? '用户' : '智能体'} · <span title={grant.subject_id}>{grant.subject_name ?? grant.subject_id}</span></TableCell><TableCell>{libraryPermissionLabels[grant.permission]}</TableCell><TableCell>{grant.expires_at ? formatTableDate(grant.expires_at) : '永久'}</TableCell><TableCell className='text-right'><Button variant='outline' size='sm' onClick={() => void revoke(grant)}>撤销授权</Button></TableCell></TableRow>)}</TableBody></Table> : failed ? <Button variant='outline' onClick={() => void refresh()}>重新加载授权列表</Button> : <EmptyView text='当前筛选下暂无授权记录' />}
    <TablePagination {...paging} pageCount={tablePageCount(total)} pending={loading} />
    <Dialog open={dialogOpen} onOpenChange={(open) => { if (!adding) setDialogOpen(open) }}>
      <DialogContent showCloseButton={!adding} className='flex max-h-[calc(100dvh-2rem)] min-w-0 flex-col sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>添加授权</DialogTitle>
          <DialogDescription>到期时间使用当前浏览器时区，留空为永久授权。</DialogDescription>
        </DialogHeader>
        <ScrollArea className='min-h-0' viewportClassName='!h-auto max-h-[calc(100dvh-12rem)] p-1.5'>
          <form id={formId} className='grid min-w-0 gap-4 sm:grid-cols-2' onSubmit={add} aria-busy={adding}>
            <Field className='min-w-0 gap-2'>
              <FieldLabel htmlFor={formId + '-type'}>对象类型</FieldLabel>
              <Select value={subjectType} disabled={adding} onValueChange={(value) => {
                setSubjectType(value as GrantSubjectType)
                setSubject(null)
              }}>
                <SelectTrigger id={formId + '-type'} className='w-full'><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value='user'>用户</SelectItem><SelectItem value='agent'>智能体</SelectItem></SelectContent>
              </Select>
            </Field>
            <Field className='min-w-0 gap-2'>
              <FieldLabel htmlFor={formId + '-permission'}>权限</FieldLabel>
              <Select value={permission} disabled={adding} onValueChange={(value) => setPermission(value as Grant['permission'])}>
                <SelectTrigger id={formId + '-permission'} className='w-full'><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value='read'>读取</SelectItem><SelectItem value='write'>读写</SelectItem><SelectItem value='manage'>管理</SelectItem></SelectContent>
              </Select>
            </Field>
            <Field className='min-w-0 gap-2 sm:col-span-2'>
              <FieldLabel htmlFor={formId + '-subject'} className='gap-0'>授权对象<RequiredMark /></FieldLabel>
              <GrantSubjectPicker key={subjectType} id={formId + '-subject'} libraryId={library.id}
                subjectType={subjectType} value={subject} disabled={adding} onChange={setSubject} />
            </Field>
            <Field className='min-w-0 gap-2 sm:col-span-2'>
              <FieldLabel htmlFor={formId + '-expiry'}>到期时间</FieldLabel>
              <Input id={formId + '-expiry'} type='datetime-local' disabled={adding} value={expiry}
                onChange={(event) => setExpiry(event.target.value)} />
            </Field>
          </form>
        </ScrollArea>
        <DialogFooter className='shrink-0'>
          <Button type='button' variant='outline' disabled={adding} onClick={() => setDialogOpen(false)}>取消</Button>
          <Button type='submit' form={formId} disabled={adding || !subject}>{adding ? '保存中…' : '添加授权'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
}

export function SettingsPanel({ library, onSaved, onDeleted }: { library: Library; onSaved: (library: Library) => void; onDeleted: () => void }) {
  const [name, setName] = useState(library.name)
  const [description, setDescription] = useState(library.description)
  const [connection, setConnection] = useState('')
  const [confirming, setConfirming] = useState<'delete' | 'unshare'>()
  useEffect(() => { setName(library.name); setDescription(library.description) }, [library.id, library.name, library.description])
  async function save(event: FormEvent) {
    event.preventDefault()
    try {
      const updated = await request<Library>(libraryPath(library.id), { method: 'PUT', body: JSON.stringify({ name, description }) })
      onSaved(updated); toast.success('知识库设置已保存')
    } catch (failure) { report('保存设置失败，请重试。', failure) }
  }
  async function checkConnection() {
    setConnection('正在检查…')
    try {
      const result = await request<{ status: string; message: string }>(libraryPath(library.id) + '/connection-check')
      setConnection(result.message)
    } catch (failure) { setConnection('暂时无法连接，请重试。'); report('连接检测失败，请重试。', failure) }
  }
  async function confirmAction(action: 'delete' | 'unshare') {
    const path = libraryPath(library.id)
    if (action === 'unshare') {
      await request(path + '/unshare', { method: 'POST' })
    } else {
      if (!library.delete_mode) throw new Error('此知识库的删除权限已变更，请刷新列表')
      const params = new URLSearchParams({ expected_mode: library.delete_mode })
      await request(path + '?' + params, { method: 'DELETE' })
    }
    if (action === 'unshare' || library.delete_mode === 'approval') {
      onSaved({ ...library, pending_action: action, can_edit: false, can_delete: false, can_unshare: false, delete_mode: null })
      toast.success('已提交审核申请')
    } else {
      toast.success('知识库已删除')
      onDeleted()
    }
  }
  return <section className='space-y-4 pt-3'>
    <form className='grid max-w-2xl gap-3 rounded-lg border p-4' onSubmit={save}>
      <label className='grid gap-1 text-sm'>名称<Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={128} disabled={!library.can_edit} /></label>
      <label className='grid gap-1 text-sm'>描述<Input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} disabled={!library.can_edit} /></label>
      <Button className='w-fit' disabled={!library.can_edit}>保存名称和描述</Button>
    </form>
    <dl className='divide-y rounded-md border px-3'>
      <Row label='可见性' value={library.visibility === 'private' ? '个人' : library.visibility === 'shared' ? '授权共享' : '租户可见'} />
      <Row label='状态' value={library.pending_action === 'delete' ? '待审核删除' : library.pending_action === 'unshare' ? '待审核取消共享' : library.status} />
      <Row label='创建时间' value={new Date(library.created_at).toLocaleString()} />
      <Row label='更新时间' value={new Date(library.updated_at).toLocaleString()} />
    </dl>
    <div className='flex flex-wrap items-center gap-3'>
      <Button variant='outline' onClick={() => void checkConnection()}>检查 BM25 索引</Button>
      {connection && <span role='status' className='text-sm text-muted-foreground'>{connection}</span>}
      {library.can_unshare && <Button variant='outline' onClick={() => setConfirming('unshare')}>取消共享</Button>}
      {library.can_delete && <Button variant='destructive' onClick={() => setConfirming('delete')}>删除知识库</Button>}
    </div>
    {confirming && <DeleteConfirmation title={confirming === 'unshare' ? '取消知识库共享' : '删除知识库'} name={library.name}
      action={confirming === 'unshare' ? '取消共享' : '删除'}
      consequence={confirming === 'unshare' || library.delete_mode === 'approval' ? '管理员通过审核后生效。' : '目录与知识库索引也会删除。'}
      close={() => setConfirming(undefined)} remove={() => confirmAction(confirming)} />}
  </section>
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className='flex justify-between gap-3 py-2 text-sm'><dt>{label}</dt><dd className='text-muted-foreground'>{value}</dd></div>
}

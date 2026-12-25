import { TableEmptyRow } from '@/components/table-empty-row'
import { TableLoadingRow } from '@/components/table-loading-row'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { WithdrawApprovalConfirmation } from '@/features/approvals/withdraw-confirmation'
import { StatusBadge } from '@/components/status-badge'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { UserDisplay } from '@/components/user-display'
import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Search, Plus, ChevronRight, RotateCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { ScopeBadge } from '@/components/scope-badge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DocumentPreviewDialog, previewSearchHit, type PreviewSource } from './document-actions'
import { SearchResults } from './document-search'
import { createLibrary, getLibraries, libraryPermissionLabels, searchLibraries, type Library, type SearchHit, type Visibility } from './api'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const labels: Record<Visibility, string> = { private: '个人', shared: '被授权共享', tenant: '租户可见' }
const errorText = (failure: unknown) => failure instanceof Error ? failure.message : '请求失败，请重试。'

export function LibraryList({ scope, onOpen, canWrite, canShare }: { scope: string; onOpen: (library: Library) => void; canWrite: boolean; canShare: boolean }) {
  const [withdrawing, setWithdrawing] = useState<Library>()
  const [filter, setFilter] = useState('all')
  const [permission, setPermission] = useState('all')
  const [query, setQuery] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [newVisibility, setNewVisibility] = useState<Visibility>('private')
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [globalQuery, setGlobalQuery] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [previewSource, setPreviewSource] = useState<PreviewSource>()
  const [hits, setHits] = useState<SearchHit[]>([])
  const [partial, setPartial] = useState(false)
  const [searchDone, setSearchDone] = useState(false)
  const [searching, setSearching] = useState(false)
  const [searchFailed, setSearchFailed] = useState(false)

  const paging = useServerTablePage([filter, query, permission].join(':'))
  const { offset } = paging
  const libraries = useQuery({
    queryKey: ['knowledge-library-list', scope, filter, query, permission, offset, paging.pageSize],
    queryFn: ({ signal }) => getLibraries({ visibility: filter, q: query, permission, offset, limit: paging.pageSize }, signal),
  })
  const { items = [], total = 0 } = libraries.data ?? {}
  const { refetch: refresh, isFetching: loading, isError: loadFailed } = libraries

  async function submitLibrary(event: FormEvent) {
    event.preventDefault(); setCreating(true)
    try {
      await createLibrary({ name, description, visibility: newVisibility })
      setName(''); setDescription(''); setCreateOpen(false); toast.success('知识库已创建')
      await refresh()
    } catch (failure) {
      toast.error('创建知识库失败，请重试。', { description: errorText(failure) })
    } finally { setCreating(false) }
  }

  async function submitSearch(event: FormEvent) {
    event.preventDefault(); setSearchDone(false); setSearching(true); setSearchFailed(false)
    try {
      const result = await searchLibraries(globalQuery)
      setSubmittedQuery(globalQuery.trim())
      setHits(result.items); setPartial(Boolean(result.partial)); setSearchDone(true)
    } catch (failure) {
      setSearchFailed(true); toast.error('全局检索失败，请重试。', { description: errorText(failure) })
    } finally { setSearching(false) }
  }

  return <div className='space-y-5'>
    <header className='flex flex-wrap items-end justify-between gap-3'>
      <p className='text-sm text-muted-foreground'>个人知识库仅创建者可见，共享知识库按授权开放。</p>
    </header>

    <section aria-labelledby='global-search-heading' className='space-y-3 rounded-lg border p-4'>
      <div><h3 id='global-search-heading' className='text-sm font-semibold'>全局检索</h3><p className='text-xs text-muted-foreground'>结果仅来自当前账号获权的知识库。</p></div>
      <form className='flex gap-2' onSubmit={submitSearch}>
        <Input aria-label='全局检索词' placeholder='搜索所有可访问知识库' value={globalQuery} onChange={(event) => setGlobalQuery(event.target.value)} required />
        <Button type='submit' disabled={searching}>{searching ? '检索中…' : <><Search className='mr-2 size-4' />检索</>}</Button>
        {searchFailed && <Button type='button' variant='outline' onClick={(event) => { event.preventDefault(); const form = event.currentTarget.form; form?.requestSubmit() }}><RotateCw className='mr-2 size-4' />重试</Button>}
      </form>
      {searchDone && <SearchResults key={submittedQuery} hits={hits} keyword={submittedQuery} partial={partial} global
        onPreview={(hit) => setPreviewSource(previewSearchHit(hit))} />}
    </section>

    <section className='space-y-3'>
      <div><h3 className='text-sm font-semibold'>可访问的知识库</h3><p className='text-xs text-muted-foreground'>选择知识库以管理文档、授权和设置。</p></div>
      <div className='flex flex-wrap items-center gap-2'>
        <Input className='h-8 w-44' aria-label='筛选知识库名称' placeholder='搜索名称或描述' value={query} onChange={(event) => setQuery(event.target.value)} />
        <TableFilter label='知识库可见性' allLabel='全部可见性' options={labels} value={filter} onChange={setFilter} />
        <TableFilter label='知识库权限' allLabel='全部权限' options={libraryPermissionLabels} value={permission} onChange={setPermission} />
        <TableRefresh busy={loading} refresh={() => void refresh()} />
        {canWrite && <Button size='sm' className='ms-auto' onClick={() => setCreateOpen(true)}><Plus />创建知识库</Button>}
      </div>
      {loadFailed ? <div className='flex items-center gap-2 text-sm text-muted-foreground'><span>无法加载知识库。</span><Button variant='outline' size='sm' onClick={() => void refresh()}><RotateCw className='mr-2 size-4' />重试</Button></div> : (
        <Table aria-label='知识库列表'>
          <TableHeader><TableRow><TableHead>名称</TableHead><TableHead>描述</TableHead><TableHead>创建者</TableHead><TableHead>可见性</TableHead><TableHead>权限</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            {libraries.isPending && <TableLoadingRow columns={6} label='正在加载知识库' />}
            {libraries.isSuccess && !items.length && <TableEmptyRow columns={6} />}
            {items.map((item) => <TableRow key={item.id}>
            <TableCell className='font-medium'><div className='flex flex-wrap items-center gap-2'>
              {item.name}
              {item.pending_action && <StatusBadge tone='warning'>{item.pending_action === 'delete' ? '待审核删除' : '待审核取消共享'}</StatusBadge>}
            </div></TableCell><TableCell className='max-w-[28rem] truncate'>{item.description || '—'}</TableCell>
            <TableCell><UserDisplay user={item.creator} fallbackUsername={item.creator_username} /></TableCell>
            <TableCell>{item.visibility === 'private' ? <ScopeBadge scope='private' /> : <Badge variant='outline'>{labels[item.visibility]}</Badge>}</TableCell><TableCell>{libraryPermissionLabels[item.access]}</TableCell>
            <TableCell><div className='flex justify-end gap-1'>
              <Button size='sm' variant='outline' disabled={Boolean(item.pending_action)} onClick={() => onOpen(item)}>打开<ChevronRight className='ml-1 size-4' /></Button>
              {item.pending_action && <Button size='icon-sm' variant='destructive' disabled={!item.withdraw_approval_id}
                aria-label={'撤消申请 ' + item.name} title='撤消申请' onClick={() => setWithdrawing(item)}><Trash2 /></Button>}
            </div></TableCell>
          </TableRow>)}</TableBody>
        </Table>
      )}
      <TablePagination {...paging} pageCount={tablePageCount(total, paging.pageSize)} pending={loading} />
    </section>

    {withdrawing?.withdraw_approval_id && <WithdrawApprovalConfirmation id={withdrawing.withdraw_approval_id}
      name={withdrawing.name} scope={scope} close={() => setWithdrawing(undefined)} onWithdrawn={async () => { await refresh() }} />}
    <DocumentPreviewDialog source={previewSource} onClose={() => setPreviewSource(undefined)} />
    <Dialog open={createOpen} onOpenChange={setCreateOpen}>
      <DialogContent>
        <DialogHeader><DialogTitle>创建知识库</DialogTitle><DialogDescription>设置名称、描述和初始可见性。</DialogDescription></DialogHeader>
        <form id='create-library-form' className='grid gap-3' onSubmit={submitLibrary}>
          <label className='grid gap-1 text-sm'>名称<Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={128} autoFocus /></label>
          <label className='grid gap-1 text-sm'>描述<Input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} /></label>
          <label className='grid gap-1 text-sm'>初始可见性<Select value={newVisibility} onValueChange={(value) => setNewVisibility(value as Visibility)}><SelectTrigger className='h-9 rounded-md border bg-background px-3'><SelectValue/></SelectTrigger><SelectContent><SelectItem value='private'>个人</SelectItem>{canShare && <><SelectItem value='shared'>授权共享</SelectItem><SelectItem value='tenant'>租户可见</SelectItem></>}</SelectContent></Select></label>
        </form>
        <DialogFooter><Button type='button' variant='outline' onClick={() => setCreateOpen(false)}>取消</Button><Button type='submit' form='create-library-form' disabled={creating}>{creating ? '正在创建…' : '创建知识库'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}

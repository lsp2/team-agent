import { lazy, Suspense, useEffect, useMemo, useState, useRef, type FormEvent } from 'react'
import { FileText, FolderPlus, Trash2, RotateCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { FilePreviewSkeleton } from '@/components/file-preview-feedback'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { EmptyView } from '@/components/empty-view'
import { UploadPanel, type CompletedUpload } from '@/features/uploads/upload-panel'
const FilePreview = lazy(() => import('@/components/file-preview').then((module) => ({ default: module.FilePreview })))
import { searchLibraries, libraryPath, request, type Folder, type Library, type LibraryDocument, type SearchHit } from './api'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const indexLabels: Record<string, string> = {
  pending: '待索引', indexing: '建立索引中', ready: '已索引', retry: '等待重试', unsupported: '无可索引正文',
}
const enc = encodeURIComponent
const errText = (failure: unknown) => failure instanceof Error ? failure.message : '请求失败'
const formatSize = (bytes: number) => bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1024 / 1024).toFixed(1) + ' MiB'

export function DocumentPanel({ library, scope, canUpload }: { library: Library; scope: string; canUpload: boolean }) {
  const [folders, setFolders] = useState<Folder[]>([])
  const [documents, setDocuments] = useState<LibraryDocument[]>([])
  const [folderId, setFolderId] = useState('')
  const [query, setQuery] = useState('')
  const [type, setType] = useState('all')
  const [folderName, setFolderName] = useState('')
  const [searchText, setSearchText] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [previewSource, setPreviewSource] = useState<{ name: string; size: number; url: string }>()
  const [deleteFolder, setDeleteFolder] = useState<Folder>()
  const [folderOpen, setFolderOpen] = useState(false)
  const [folderSaving, setFolderSaving] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [searchDone, setSearchDone] = useState(false)
  const [searchPartial, setSearchPartial] = useState(false)
  const [searchFailed, setSearchFailed] = useState(false)
  const searchForm = useRef<HTMLFormElement>(null)
  const [deleteDoc, setDeleteDoc] = useState<LibraryDocument>()

  async function refresh() {
    setLoadFailed(false); setLoading(true)
    try {
      const [f, d] = await Promise.all([
        request<{ items: Folder[] }>(libraryPath(library.id) + '/folders'),
        request<{ items: LibraryDocument[] }>(libraryPath(library.id) + '/documents' + (query ? '?q=' + enc(query) : '')),
      ])
      setFolders(f.items); setDocuments(d.items)
    } finally { setLoading(false) }
  }
  useEffect(() => { setFolderId(''); void refresh().catch(() => { setLoadFailed(true); toast.error('文档列表加载失败，请重试。') }) }, [library.id, query])

  const filteredDocs = useMemo(() => documents.filter((doc) => {
    if (folderId && doc.folder_id !== folderId) return false
    if (type === 'image' && !doc.content_type.startsWith('image/')) return false
    if (type === 'text' && !doc.content_type.startsWith('text/') && doc.content_type !== 'application/json') return false
    if (type === 'other' && (doc.content_type.startsWith('image/') || doc.content_type.startsWith('text/') || doc.content_type === 'application/json')) return false
    return true
  }), [documents, folderId, type])

  async function createFolder(event: FormEvent) {
    event.preventDefault(); setFolderSaving(true)
    try {
      const item = await request<Folder>(libraryPath(library.id) + '/folders', { method: 'POST', body: JSON.stringify({ name: folderName, parent_id: folderId || null }) })
      setFolders((old) => [...old, item]); setFolderName(''); setFolderOpen(false)
      return true
    } catch (failure) { toast.error('创建目录失败，请重试。', { description: errText(failure) }); return false }
    finally { setFolderSaving(false) }
  }
  async function attach(upload: CompletedUpload) {
    try {
      await request(libraryPath(library.id) + '/documents', { method: 'POST', body: JSON.stringify({ upload_id: upload.id, folder_id: folderId || null }) })
      await refresh(); toast.success('文档已加入资料库')
    } catch (failure) { toast.error('关联文档失败，请重试。', { description: errText(failure) }); throw failure }
  }
  async function runSearch(event: FormEvent) {
    event.preventDefault(); setSearchDone(false); setSearchFailed(false)
    try {
      const result = await searchLibraries(searchText, library.id)
      setHits(result.items)
      setSearchPartial(Boolean(result.partial))
      setSearchDone(true)
    } catch (failure) {
      setSearchFailed(true)
      toast.error('文档检索失败，请重试。', { description: errText(failure) })
    }
  }
  function preview(doc: LibraryDocument) {
    setPreviewSource({
      name: doc.name, size: doc.size,
      url: '/api/v1' + libraryPath(library.id) + '/documents/' + enc(doc.id) + '/download',
    })
  }
  async function removeDocument() {
    if (!deleteDoc) return
    try { await request(libraryPath(library.id) + '/documents/' + enc(deleteDoc.id), { method: 'DELETE' }) } catch (failure) { toast.error('删除文档失败，请重试。', { description: errText(failure) }); throw failure }
    setDocuments((old) => old.filter((doc) => doc.id !== deleteDoc.id)); setDeleteDoc(undefined)
  }
  async function removeFolder() {
    if (!deleteFolder) return
    try { await request(libraryPath(library.id) + '/folders/' + enc(deleteFolder.id), { method: 'DELETE' }) } catch (failure) { toast.error('删除目录失败，请重试。', { description: errText(failure) }); throw failure }
    setFolders((old) => old.filter((folder) => folder.id !== deleteFolder.id)); setDeleteFolder(undefined)
  }

  return <div className='grid min-w-0 gap-4 pt-3 lg:grid-cols-[260px_minmax(0,1fr)]'>
    <aside className='space-y-3 rounded-lg border p-3'>
      <h3 className='flex items-center gap-2 text-sm font-semibold'><FileText className='size-4' />文件目录</h3>
      <ScrollArea className='max-h-[28rem] pr-2'>
        <button className={'w-full rounded-md px-2 py-1.5 text-left text-sm ' + (!folderId ? 'bg-accent' : 'hover:bg-muted')} onClick={() => setFolderId('')}>全部文档</button>
        <FolderTree folders={folders} parentId={null} selectedId={folderId} onSelect={setFolderId} onDelete={setDeleteFolder} canEdit={library.access !== 'read'} />
      </ScrollArea>
      {library.access !== 'read' && <Button className='w-full' variant='outline' onClick={() => setFolderOpen(true)}><FolderPlus className='mr-2 size-4' />新建目录</Button>}
      <p className='text-xs text-muted-foreground'>{folderId ? '新目录将创建在选中目录内。' : '选中“全部文档”可创建根目录。'}</p>
    </aside>

    <section className='min-w-0 space-y-4'>
      {canUpload && library.access !== 'read' && <Button variant='outline' onClick={() => setUploadOpen(true)}>上传文件</Button>}
      <div className='flex flex-wrap gap-2'>
        <Input aria-label='筛选文档名称' placeholder='按文件名筛选' value={query} onChange={(event) => setQuery(event.target.value)} />
        <Select value={type} onValueChange={setType}><SelectTrigger className='h-9 rounded-md border bg-background px-3 text-sm' aria-label='按文件类型筛选'><SelectValue/></SelectTrigger><SelectContent><SelectItem value='all'>全部类型</SelectItem><SelectItem value='text'>文本</SelectItem><SelectItem value='image'>图片</SelectItem><SelectItem value='other'>其他</SelectItem></SelectContent></Select>
      </div>
      {loadFailed && <div className='flex items-center gap-2 text-sm text-muted-foreground'><span>无法加载文档列表。</span><Button size='sm' variant='outline' onClick={() => void refresh().catch(() => { setLoadFailed(true); toast.error('文档列表加载失败，请重试。') })}><RotateCw className='mr-2 size-4' />重试</Button></div>}
      {loading ? <p role='status' className='text-sm text-muted-foreground'>正在加载文档…</p> : filteredDocs.length ? <Table>
        <TableHeader><TableRow><TableHead>文件名</TableHead><TableHead>类型</TableHead><TableHead>检索索引</TableHead><TableHead>大小</TableHead><TableHead>上传时间</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader>
        <TableBody>{filteredDocs.map((doc) => <TableRow key={doc.id}><TableCell className='max-w-[20rem] truncate font-medium'>{doc.name}</TableCell><TableCell>{doc.content_type}</TableCell><TableCell><Badge variant='outline'>{indexLabels[doc.index_status ?? 'pending']}</Badge></TableCell><TableCell>{formatSize(doc.size)}</TableCell><TableCell>{new Date(doc.created_at).toLocaleString()}</TableCell><TableCell className='text-right'><div className='flex justify-end gap-2'><Button size='sm' variant='outline' onClick={() => preview(doc)}>预览</Button><a className='inline-flex h-9 items-center rounded-md border px-3 text-sm' href={'/api/v1' + libraryPath(library.id) + '/documents/' + enc(doc.id) + '/download'}>下载</a>{library.access !== 'read' && <Button size='icon' variant='ghost' aria-label={'删除' + doc.name} onClick={() => setDeleteDoc(doc)}><Trash2 className='size-4' /></Button>}</div></TableCell></TableRow>)}</TableBody>
      </Table> : !loadFailed ? <p className='rounded-md border p-4 text-sm text-muted-foreground'>当前条件下没有文档</p> : null}

      <section className='space-y-3 rounded-lg border p-3'>
        <h3 className='text-sm font-semibold'>文档检索</h3>
        <form ref={searchForm} className='flex gap-2' onSubmit={runSearch}><Input aria-label='库内检索词' placeholder='只检索当前资料库' value={searchText} onChange={(event) => setSearchText(event.target.value)} required /><Button id='library-search-submit'>检索</Button></form>
        {hits.length > 0 && <ScrollArea className='max-h-64 rounded-md border'><ul className='divide-y'>{hits.map((hit, index) => <li key={hit.document_id + '-' + index} className='p-3'><p className='text-xs text-muted-foreground'>{hit.document_name ?? hit.document_id} · {hit.score.toFixed(3)}</p><p className='mt-1 text-sm'>{hit.text}</p></li>)}</ul></ScrollArea>}
        {searchFailed && <Button variant='outline' size='sm' onClick={() => searchForm.current?.requestSubmit()}>重试检索</Button>}
        {searchDone && hits.length === 0 && <EmptyView text={searchPartial ? '文档仍在建立索引，请稍后再查。' : '未找到相关文档，可尝试更换关键词。'} />}
      </section>
    </section>

    <Dialog open={folderOpen} onOpenChange={setFolderOpen}>
      <DialogContent><DialogHeader><DialogTitle>新建目录</DialogTitle><DialogDescription>{folderId ? '将在所选目录下创建子目录。' : '将在资料库根目录创建文件夹。'}</DialogDescription></DialogHeader>
        <form id="create-folder-form" className="grid gap-3" onSubmit={createFolder}>
          <Input aria-label="目录名称" placeholder="目录名称" value={folderName} onChange={(event) => setFolderName(event.target.value)} required maxLength={128} autoFocus />
        </form>
        <DialogFooter><Button type="button" variant="outline" onClick={() => setFolderOpen(false)}>取消</Button><Button type="submit" form="create-folder-form" disabled={folderSaving}>{folderSaving ? "正在创建…" : "创建目录"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
      <DialogContent className="max-w-2xl"><DialogHeader><DialogTitle>上传文档</DialogTitle><DialogDescription>文件完成分片上传后会关联到当前目录。</DialogDescription></DialogHeader>
        <UploadPanel scope={scope + ':' + library.id} onComplete={async (upload) => { await attach(upload); setUploadOpen(false) }} />
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(previewSource)} onOpenChange={(open) => { if (!open) setPreviewSource(undefined) }}>
      <DialogContent className='flex max-h-[90vh] flex-col max-w-4xl'>
        <DialogHeader>
          <DialogTitle className='truncate'>{previewSource?.name || '文件预览'}</DialogTitle>
          <DialogDescription>知识库文档</DialogDescription>
        </DialogHeader>
        {previewSource && (
          <>
            <div className='h-[min(64vh,42rem)] min-h-0 min-w-0'>
              <Suspense fallback={<FilePreviewSkeleton />}>
                <FilePreview source={previewSource} />
              </Suspense>
            </div>
            <DialogFooter><Button asChild variant='outline'><a href={previewSource.url}>下载原文件</a></Button></DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
    {deleteDoc && <DeleteConfirmation title='删除文档' name={deleteDoc.name} close={() => setDeleteDoc(undefined)} remove={removeDocument} />}
    {deleteFolder && <DeleteConfirmation title='删除目录' name={deleteFolder.name} consequence='目录仅能在为空时删除。' close={() => setDeleteFolder(undefined)} remove={removeFolder} />}
  </div>
}

function FolderTree({ folders, parentId, selectedId, onSelect, onDelete, canEdit, depth = 0 }: {
  folders: Folder[]; parentId: string | null; selectedId: string; onSelect: (id: string) => void; onDelete: (folder: Folder) => void; canEdit: boolean; depth?: number
}) {
  const children = folders.filter((folder) => folder.parent_id === parentId)
  return <ul>{children.map((folder) => <li key={folder.id}>
    <div className='flex min-w-0 items-center gap-1' style={{ paddingInlineStart: (depth * 12) + 'px' }}>
      <button className={'min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left text-sm ' + (selectedId === folder.id ? 'bg-accent' : 'hover:bg-muted')} onClick={() => onSelect(folder.id)}>{folder.name}</button>
      {canEdit && <Button size='icon' variant='ghost' aria-label={'删除目录' + folder.name} onClick={() => onDelete(folder)}><Trash2 className='size-3.5' /></Button>}
    </div>
    <FolderTree folders={folders} parentId={folder.id} selectedId={selectedId} onSelect={onSelect} onDelete={onDelete} canEdit={canEdit} depth={depth + 1} />
  </li>)}</ul>
}


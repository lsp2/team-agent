import { TableFilter, TableRefresh } from '@/components/table-filter'
import { formatTableDate } from '@/lib/table-date'
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { FileText, Folder as FolderIcon, Folders, FolderPlus, Search, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { FileTree, FileTreeActions, FileTreeFile, FileTreeFolder } from '@/components/ai-elements/file-tree'
import { Button } from '@/components/ui/button'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { UploadPanel, type CompletedUpload } from '@/features/uploads/upload-panel'
import { libraryPath, request, type Folder, type Library, type LibraryDocument } from './api'
import { DocumentSearch } from './document-search'
import { DocumentActions, DocumentPreviewDialog, documentUrl, previewSearchHit, type PreviewSource } from './document-actions'

const indexLabels: Record<string, string> = {
  pending: '待索引', indexing: '建立索引中', ready: '已索引', retry: '等待重试', unsupported: '无可索引正文',
  ocr_pending: '等待 OCR', ocr_indexing: '正在识别', ocr_retry: 'OCR 等待重试',
  ocr_empty: '未识别到文字', ocr_limited: '超出 OCR 资源上限',
}
const indexTones: Record<string, StatusTone> = {
  pending: 'warning', indexing: 'info', ready: 'success', retry: 'warning', unsupported: 'neutral',
  ocr_pending: 'warning', ocr_indexing: 'info', ocr_retry: 'warning', ocr_empty: 'neutral', ocr_limited: 'danger',
}
const enc = encodeURIComponent
const errText = (failure: unknown) => failure instanceof Error ? failure.message : '请求失败'
const formatSize = (bytes: number) => bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1024 / 1024).toFixed(1) + ' MiB'

export function DocumentPanel({ library, scope, canUpload }: { library: Library; scope: string; canUpload: boolean }) {
  const [folders, setFolders] = useState<Folder[]>([])
  const [documents, setDocuments] = useState<LibraryDocument[]>([])
  const [folderId, setFolderId] = useState('')
  const [selectedDoc, setSelectedDoc] = useState<LibraryDocument>()
  const [expandedFolders, setExpandedFolders] = useState(new Set<string>())
  const [query, setQuery] = useState('')
  const [type, setType] = useState('all')
  const [indexStatus, setIndexStatus] = useState('all')
  const [folderName, setFolderName] = useState('')
  const [previewSource, setPreviewSource] = useState<PreviewSource>()
  const [deleteFolder, setDeleteFolder] = useState<Folder>()
  const [folderOpen, setFolderOpen] = useState(false)
  const [folderSaving, setFolderSaving] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [loading, setLoading] = useState(true)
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
  useEffect(() => { setFolderId(''); setSelectedDoc(undefined); setExpandedFolders(new Set()) }, [library.id])
  function refreshList() {
    void refresh().catch(() => { setLoadFailed(true); toast.error('文档列表加载失败，请重试。') })
  }
  useEffect(refreshList, [library.id, query])

  const hasPendingIndex = documents.some((doc) => ['pending', 'indexing', 'retry', 'ocr_pending', 'ocr_indexing', 'ocr_retry'].includes(doc.index_status ?? ''))
  useEffect(() => {
    if (!hasPendingIndex || loading) return
    const abort = new AbortController()
    let polling = false
    const timer = window.setInterval(() => {
      if (document.hidden || polling) return
      polling = true
      void request<{ items: LibraryDocument[] }>(
        libraryPath(library.id) + '/documents' + (query ? '?q=' + enc(query) : ''), { signal: abort.signal },
      ).then((result) => {
        if (!abort.signal.aborted) {
          const statuses = new Map(result.items.map((doc) => [doc.id, doc.index_status]))
          setDocuments((current) => current.map((doc) => statuses.has(doc.id)
            ? { ...doc, index_status: statuses.get(doc.id) } : doc))
        }
      }).catch(() => {}).finally(() => { polling = false })
    }, 5000)
    return () => { window.clearInterval(timer); abort.abort() }
  }, [hasPendingIndex, library.id, loading, query])

  const folderScope = useMemo(() => {
    if (!folderId) return null
    const ids = new Set([folderId])
    const queue = [folderId]
    for (let index = 0; index < queue.length; index++) {
      for (const child of folders) {
        if (child.parent_id === queue[index] && !ids.has(child.id)) {
          ids.add(child.id)
          queue.push(child.id)
        }
      }
    }
    return ids
  }, [folders, folderId])

  const filteredDocs = useMemo(() => documents.filter((doc) => {
    if (selectedDoc && doc.id !== selectedDoc.id) return false
    if (folderScope && (!doc.folder_id || !folderScope.has(doc.folder_id))) return false
    if (indexStatus !== 'all' && (doc.index_status ?? 'pending') !== indexStatus) return false
    if (type === 'image' && !doc.content_type.startsWith('image/')) return false
    if (type === 'text' && !doc.content_type.startsWith('text/') && doc.content_type !== 'application/json') return false
    if (type === 'other' && (doc.content_type.startsWith('image/') || doc.content_type.startsWith('text/') || doc.content_type === 'application/json')) return false
    return true
  }), [documents, folderScope, selectedDoc, type, indexStatus])

  async function createFolder(event: FormEvent) {
    event.preventDefault(); setFolderSaving(true)
    try {
      const item = await request<Folder>(libraryPath(library.id) + '/folders', { method: 'POST', body: JSON.stringify({ name: folderName, parent_id: folderId || null }) })
      setFolders((old) => [...old, item]); setFolderName(''); setFolderOpen(false)
      if (folderId) setExpandedFolders((current) => new Set([...current, folderId]))
      return true
    } catch (failure) { toast.error('创建目录失败，请重试。', { description: errText(failure) }); return false }
    finally { setFolderSaving(false) }
  }
  async function attach(upload: CompletedUpload) {
    try {
      await request(libraryPath(library.id) + '/documents', { method: 'POST', body: JSON.stringify({ upload_id: upload.id, folder_id: folderId || null }) })
      await refresh(); toast.success('文档已加入知识库')
    } catch (failure) { toast.error('关联文档失败，请重试。', { description: errText(failure) }); throw failure }
  }
  function preview(doc: LibraryDocument) {
    setPreviewSource({
      name: doc.name, size: doc.size,
      url: documentUrl(library.id, doc.id),
    })
  }
  async function removeDocument() {
    if (!deleteDoc) return
    try { await request(libraryPath(library.id) + '/documents/' + enc(deleteDoc.id), { method: 'DELETE' }) } catch (failure) { toast.error('删除文档失败，请重试。', { description: errText(failure) }); throw failure }
    setDocuments((old) => old.filter((doc) => doc.id !== deleteDoc.id))
    if (selectedDoc?.id === deleteDoc.id) setSelectedDoc(undefined)
    setDeleteDoc(undefined)
  }
  async function removeFolder() {
    if (!deleteFolder) return
    try { await request(libraryPath(library.id) + '/folders/' + enc(deleteFolder.id), { method: 'DELETE' }) } catch (failure) { toast.error('删除目录失败，请重试。', { description: errText(failure) }); throw failure }
    setFolders((old) => old.filter((folder) => folder.id !== deleteFolder.id))
    if (folderId === deleteFolder.id) setFolderId(deleteFolder.parent_id ?? '')
    setExpandedFolders((current) => {
      const next = new Set(current)
      next.delete(deleteFolder.id)
      return next
    })
    setDeleteFolder(undefined)
  }

  const selectedPath = selectedDoc ? 'document:' + selectedDoc.id : folderId || 'all'

  return <div className='grid min-w-0 gap-4 pt-3 lg:grid-cols-[260px_minmax(0,1fr)]'>
    <aside className='min-w-0 space-y-3'>
      <div className='flex min-h-8 items-center justify-between gap-2'>
        <h3 className='text-sm font-semibold'>文件目录</h3>
        {library.access !== 'read' && (
          <Button type='button' variant='ghost' size='icon-sm' title='新建目录' aria-label='新建目录'
            onClick={() => setFolderOpen(true)}><FolderPlus aria-hidden='true' /></Button>
        )}
      </div>
      <ScrollArea viewportClassName='!h-auto max-h-[28rem]'>
        <FileTree aria-label='文件目录' expanded={expandedFolders} selectedPath={selectedPath}
          onExpandedChange={setExpandedFolders} onSelect={(path) => {
            if (path.startsWith('document:')) {
              const doc = documents.find((item) => 'document:' + item.id === path)
              if (doc) { setSelectedDoc(doc); setFolderId(doc.folder_id ?? '') }
              return
            }
            setSelectedDoc(undefined)
            setFolderId(path === 'all' ? '' : path)
            if (path !== 'all' && (folders.some((folder) => folder.parent_id === path) || documents.some((doc) => doc.folder_id === path))) {
              setExpandedFolders((current) => new Set([...current, path]))
            }
          }}>
          <FileTreeFile path='all' name='全部文档' icon={<Folders className='size-4 text-muted-foreground' />} />
          <FolderTree folders={folders} documents={documents} selectedPath={selectedPath}
            onDeleteFolder={library.access === 'read' ? undefined : setDeleteFolder} />
        </FileTree>
      </ScrollArea>
    </aside>

    <section className='min-w-0 space-y-4'>
      <DocumentSearch scope={scope} libraryId={library.id} folderId={folderId || undefined} documentId={selectedDoc?.id}
        selection={selectedDoc?.name ?? folders.find((item) => item.id === folderId)?.name ?? library.name}
        onPreview={(hit) => setPreviewSource(previewSearchHit(hit))} />
      {canUpload && library.access !== 'read' && <div className='flex justify-end'>
        <Button type='button' size='sm' onClick={() => setUploadOpen(true)}>
          <Upload aria-hidden='true' />上传文件
        </Button>
      </div>}
      <div role='group' aria-label='文档筛选' className='flex flex-wrap items-center gap-2'>
        <InputGroup className='h-8 w-full sm:max-w-56'>
          <InputGroupAddon><Search aria-hidden='true' /></InputGroupAddon>
          <InputGroupInput aria-label='筛选文档名称' placeholder='按文件名筛选'
            value={query} onChange={(event) => setQuery(event.target.value)} />
        </InputGroup>
        <TableFilter label='文件类型' allLabel='全部类型' options={{ text: '文本', image: '图片', other: '其他' }} value={type} onChange={setType} />
        <TableFilter label='检索索引状态' allLabel='全部索引状态' options={indexLabels} value={indexStatus} onChange={setIndexStatus} />
        <TableRefresh busy={loading} refresh={refreshList} />
      </div>
      {loadFailed && <p className='text-sm text-muted-foreground'>无法加载文档列表。</p>}
      {loading ? <p role='status' className='text-sm text-muted-foreground'>正在加载文档…</p> : filteredDocs.length ? <Table>
        <TableHeader><TableRow><TableHead>文件名</TableHead><TableHead>类型</TableHead><TableHead>检索索引</TableHead><TableHead>大小</TableHead><TableHead>上传时间</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader>
        <TableBody>{filteredDocs.map((doc) => <TableRow key={doc.id}><TableCell className='max-w-[20rem] truncate font-medium'>{doc.name}</TableCell><TableCell>{doc.content_type}</TableCell><TableCell><StatusBadge tone={indexTones[doc.index_status ?? 'pending'] ?? 'neutral'}>{indexLabels[doc.index_status ?? 'pending'] ?? '未知状态'}</StatusBadge></TableCell><TableCell>{formatSize(doc.size)}</TableCell><TableCell><time dateTime={doc.created_at}>{formatTableDate(doc.created_at)}</time></TableCell><TableCell className='text-right'><div className='flex justify-end gap-1'><DocumentActions name={doc.name} url={documentUrl(library.id, doc.id)} onPreview={() => preview(doc)} />{library.access !== 'read' && <Button size='icon-sm' variant='destructive' aria-label={'删除 ' + doc.name} onClick={() => setDeleteDoc(doc)}><Trash2 className='size-4' /></Button>}</div></TableCell></TableRow>)}</TableBody>
      </Table> : !loadFailed ? <p className='rounded-md border p-4 text-sm text-muted-foreground'>当前条件下没有文档</p> : null}

    </section>

    <Dialog open={folderOpen} onOpenChange={setFolderOpen}>
      <DialogContent><DialogHeader><DialogTitle>新建目录</DialogTitle><DialogDescription>{folderId ? '将在所选目录下创建子目录。' : '将在知识库根目录创建文件夹。'}</DialogDescription></DialogHeader>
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
    <DocumentPreviewDialog source={previewSource} onClose={() => setPreviewSource(undefined)} />
    {deleteDoc && <DeleteConfirmation title='删除文档' name={deleteDoc.name} close={() => setDeleteDoc(undefined)} remove={removeDocument} />}
    {deleteFolder && <DeleteConfirmation title='删除目录' name={deleteFolder.name} consequence='目录仅能在为空时删除。' close={() => setDeleteFolder(undefined)} remove={removeFolder} />}
  </div>
}

function FolderTree({ folders, documents, selectedPath, onDeleteFolder }: {
  folders: Folder[]
  documents: LibraryDocument[]
  selectedPath: string
  onDeleteFolder?: (folder: Folder) => void
}) {
  const entries = new Map<string | null, { folders: Folder[]; documents: LibraryDocument[] }>()
  function childrenOf(id: string | null) {
    const children = entries.get(id) ?? { folders: [], documents: [] }
    entries.set(id, children)
    return children
  }
  for (const folder of folders) childrenOf(folder.parent_id).folders.push(folder)
  for (const document of documents) childrenOf(document.folder_id).documents.push(document)

  function render(parentId: string | null): ReactNode {
    const children = entries.get(parentId)
    if (!children) return null
    return (
      <>
        {children.folders.map((folder) => {
          const actions = selectedPath === folder.id && onDeleteFolder && (
            <FileTreeActions className='shrink-0' aria-label='目录操作'>
              <Trash2 role='button' tabIndex={0} aria-label={'删除目录 ' + folder.name}
                className='size-4 cursor-pointer text-muted-foreground hover:text-destructive focus-visible:text-destructive'
                onClick={() => onDeleteFolder(folder)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  onDeleteFolder(folder)
                }}>
                <title>删除目录</title>
              </Trash2>
            </FileTreeActions>
          )
          return entries.has(folder.id) ? (
            <FileTreeFolder key={folder.id} path={folder.id} name={folder.name} actions={actions}>
              {render(folder.id)}
            </FileTreeFolder>
          ) : (
            <FileTreeFile key={folder.id} path={folder.id} name={folder.name} actions={actions}
              icon={<FolderIcon className='size-4 text-blue-500' />} />
          )
        })}
        {children.documents.map((doc) => (
          <FileTreeFile key={doc.id} path={'document:' + doc.id} name={doc.name} title={doc.name}
            icon={<FileText className='size-4 text-muted-foreground' />} />
        ))}
      </>
    )
  }
  return render(null)
}

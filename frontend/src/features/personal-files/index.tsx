import { TablePagination, useServerTablePage } from '@/components/table-pagination'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, ChevronRight, Download, Ellipsis, Folder, FolderInput, FolderPlus, Home, RefreshCw, Search, Trash2, Upload, X } from 'lucide-react'
import { Fragment, lazy, Suspense, useEffect, useRef, useState, type DragEvent, type HTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { FilePreviewSkeleton } from '@/components/file-preview-feedback'
import { FileTypeIcon } from '@/components/file-type-icon'
import { personalUploadAccept } from '@/lib/file-formats'
import { TableEmptyState } from '@/components/table-empty-state'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub } from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatTableDate } from '@/lib/table-date'
import { navigate } from '@/lib/router'
import { cn } from '@/lib/utils'
import { AddToKnowledgeDialog } from './add-to-knowledge'
import { folderPath, personalFiles, type Entry, type Sort } from './api'
import { FileDialog, folderChain, ROOT, type Operation } from './dialogs'
import { useFileTransfers } from './use-file-transfers'

const MAX_SELECTION = 200
const FILE_MIME = 'application/x-team-agent-file-selection'
const FilePreview = lazy(() => import('@/components/file-preview').then((module) => ({ default: module.FilePreview })))

function fileSize(size: number | null) {
  if (size == null) return '—'
  if (size >= 1024 ** 2) return (size / 1024 ** 2).toFixed(1) + ' MiB'
  return size >= 1024 ? (size / 1024).toFixed(1) + ' KiB' : size + ' B'
}

type EntryMenuProps = {
  item: Entry
  writable: boolean
  onEdit: (operation: Operation) => void
  onAddToKnowledge?: (entry: Entry) => void
}

function EntryMenuItems({ item, writable, onEdit, onAddToKnowledge, MenuItem }: EntryMenuProps & {
  MenuItem: typeof DropdownMenuItem | typeof ContextMenuItem
}) {
  return (
    <>
      <MenuItem asChild>
        <a href={item.kind === 'folder' ? personalFiles.archive([item.id]) : personalFiles.download(item.id)} download>
          {item.kind === 'folder' ? '打包下载' : '下载'}
        </a>
      </MenuItem>
      {item.kind === 'file' && onAddToKnowledge && (
        <MenuItem onSelect={() => onAddToKnowledge(item)}>添加到知识库</MenuItem>
      )}
      {writable && <>
        <MenuItem onSelect={() => onEdit({ kind: 'rename', item })}>重命名</MenuItem>
        <MenuItem onSelect={() => onEdit({ kind: 'move', ids: [item.id] })}>移动</MenuItem>
        <MenuItem onSelect={() => onEdit({ kind: 'delete', ids: [item.id] })} className='text-destructive'>删除</MenuItem>
      </>}
    </>
  )
}

function EntryMenu(props: EntryMenuProps) {
  const label = props.item.name + ' 操作'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type='button' size='icon-sm' variant='ghost' aria-label={label} title={label}><Ellipsis /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' onClick={(event) => event.stopPropagation()}>
        <EntryMenuItems {...props} MenuItem={DropdownMenuItem} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function PersonalFilesPage({ selectedFolder, writable, canAddToKnowledge }: {
  selectedFolder: string | null
  writable: boolean
  canAddToKnowledge: boolean
}) {
  const client = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const dragged = useRef<string[]>([])
  const [dropTarget, setDropTarget] = useState<string>()
  const [expanded, setExpanded] = useState(new Set<string>())
  const [selection, setSelection] = useState<string[]>([])
  const [previewed, setPreviewed] = useState<Entry | null>(null)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>('name')
  const [reverse, setReverse] = useState(false)
  const [knowledgeFile, setKnowledgeFile] = useState<Entry | null>(null)
  const openKnowledgeDialog = canAddToKnowledge ? setKnowledgeFile : undefined
  const [operation, setOperation] = useState<Operation | null>(null)
  const [busy, setBusy] = useState(false)

  const folders = useQuery({ queryKey: ['personal-files', 'tree'], queryFn: ({ signal }) => personalFiles.tree(signal) })
  const available = folders.data?.items ?? []
  const byId = new Map(available.map((item) => [item.id, item]))
  const parent = selectedFolder && (!folders.isSuccess || byId.has(selectedFolder)) ? selectedFolder : null
  const path = folderChain(byId, parent)
  const children = new Map<string, Entry[]>()
  for (const item of available) {
    const key = item.parent_id ?? ROOT
    const level = children.get(key) ?? []
    level.push(item)
    children.set(key, level)
  }

  const paging = useServerTablePage(JSON.stringify([parent, query, sort, reverse]))
  const listing = useQuery({
    queryKey: ['personal-files', 'entries', parent, query, sort, reverse, paging.offset, paging.pageSize],
    queryFn: ({ signal }) => personalFiles.list(parent, query, sort, reverse, paging.offset, signal, paging.pageSize),
  })
  const items = listing.data?.items ?? []
  const itemIds = new Set(items.map((item) => item.id))
  const selectedIds = new Set(selection)
  const selectedRows = selection.filter((id) => itemIds.has(id)).length
  const allChecked = itemIds.size > 0 && selectedRows === itemIds.size
  const preview = previewed && (items.find((item) => item.id === previewed.id) ?? previewed)

  function refresh() {
    void client.invalidateQueries({ queryKey: ['personal-files'] })
  }

  const transfers = useFileTransfers(refresh)

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 200)
    return () => window.clearTimeout(timer)
  }, [search])

  useEffect(() => {
    setSelection([])
    setPreviewed(null)
    setSearch('')
    setQuery('')
  }, [selectedFolder])

  useEffect(() => {
    if (!selectedFolder || !folders.data) return
    const all = new Map(folders.data.items.map((item) => [item.id, item]))
    setExpanded((current) => new Set([...current, ...folderChain(all, selectedFolder).map((item) => item.id)]))
  }, [selectedFolder, folders.data])

  function toggleSelection(id: string) {
    setSelection((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id)
      return current.length < MAX_SELECTION ? [...current, id] : current
    })
  }

  function toggleAllRows() {
    setSelection((current) => {
      const checkedIds = new Set(current)
      const remaining = [...itemIds].filter((id) => !checkedIds.has(id))
      if (!remaining.length || current.length >= MAX_SELECTION) {
        return current.filter((id) => !itemIds.has(id))
      }
      return [...current, ...remaining.slice(0, MAX_SELECTION - current.length)]
    })
  }

  function openFolder(id: string | null) {
    navigate(folderPath(id).slice(1))
  }

  function dragStart(event: DragEvent, item: Entry) {
    event.stopPropagation()
    if (!writable || busy) return
    dragged.current = selection.includes(item.id) ? selection : [item.id]
    event.dataTransfer.setData(FILE_MIME, '1')
    event.dataTransfer.effectAllowed = 'move'
  }

  function dragEnd() {
    dragged.current = []
    setDropTarget(undefined)
  }

  function dropProps(target: string | null): HTMLAttributes<HTMLElement> {
    function accepts(event: DragEvent) {
      return writable && !busy && (event.dataTransfer.types.includes('Files') ||
        (dragged.current.length > 0 && event.dataTransfer.types.includes(FILE_MIME)))
    }

    return {
      onDragOver: (event) => {
        if (!accepts(event)) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = dragged.current.length ? 'move' : 'copy'
        setDropTarget(target ?? ROOT)
      },
      onDragLeave: (event) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        setDropTarget((current) => current === (target ?? ROOT) ? undefined : current)
      },
      onDrop: (event) => {
        if (!accepts(event)) return
        event.preventDefault()
        event.stopPropagation()
        const ids = dragged.current
        dragEnd()
        if (ids.length) void move(ids, target)
        else if (event.dataTransfer.files.length) transfers.add(Array.from(event.dataTransfer.files), target)
      },
    }
  }

  async function move(ids: string[], target: string | null) {
    if (busy) return
    setBusy(true)
    try {
      const result = await personalFiles.move(ids, target)
      if (result.count) toast.success('已移动 ' + result.count + ' 个项目')
      setSelection([])
      if (previewed && ids.includes(previewed.id)) setPreviewed(null)
      setOperation(null)
      refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '移动失败')
    } finally {
      setBusy(false)
    }
  }

  async function save(value?: string) {
    if (!operation || busy) return
    if (operation.kind === 'move') {
      await move(operation.ids, value === ROOT ? null : value ?? null)
      return
    }
    setBusy(true)
    try {
      if (operation.kind === 'new') {
        await personalFiles.folder(value ?? '', parent)
        toast.success('文件夹已创建')
      } else if (operation.kind === 'rename') {
        const renamed = await personalFiles.rename(operation.item.id, value ?? '')
        if (previewed?.id === renamed.id) setPreviewed(renamed)
        toast.success('已重命名')
      } else {
        await personalFiles.delete(operation.ids)
        if (path.some((item) => operation.ids.includes(item.id))) openFolder(null)
        setSelection([])
        if (previewed && operation.ids.includes(previewed.id)) setPreviewed(null)
        toast.success('已删除所选项目')
      }
      setOperation(null)
      refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  function renderTree(parentId: string) {
    return (children.get(parentId) ?? []).map((item) => {
      const current = item.id === parent
      const hasChildren = children.has(item.id)
      const row = (
        <ContextMenuTrigger asChild>
          <SidebarMenuButton type='button' isActive={current || dropTarget === item.id}
            aria-current={current ? 'location' : undefined} title={item.name} onClick={() => openFolder(item.id)}>
            {hasChildren && <ChevronRight className='transition-transform group-data-[state=open]/collapsible:rotate-90' />}
            <Folder />
            <span>{item.name}</span>
          </SidebarMenuButton>
        </ContextMenuTrigger>
      )
      return (
        <SidebarMenuItem key={item.id} {...dropProps(item.id)}
          draggable={writable && !busy} onDragStart={(event) => dragStart(event, item)} onDragEnd={dragEnd}>
          <ContextMenu>
            {hasChildren ? (
              <Collapsible className='group/collapsible' open={expanded.has(item.id)} onOpenChange={(open) => {
                setExpanded((previous) => {
                  const next = new Set(previous)
                  if (open) next.add(item.id)
                  else next.delete(item.id)
                  return next
                })
              }}>
                <CollapsibleTrigger asChild>{row}</CollapsibleTrigger>
                <CollapsibleContent>
                  <SidebarMenuSub>{expanded.has(item.id) ? renderTree(item.id) : null}</SidebarMenuSub>
                </CollapsibleContent>
              </Collapsible>
            ) : row}
            <ContextMenuContent>
              <EntryMenuItems item={item} writable={writable} onEdit={setOperation} MenuItem={ContextMenuItem} />
            </ContextMenuContent>
          </ContextMenu>
        </SidebarMenuItem>
      )
    })
  }

  return (
    <div className={cn('grid min-h-[32rem] min-w-0 rounded-xl border bg-background md:grid-cols-[minmax(12rem,1fr)_minmax(0,4fr)]',
        preview ? 'lg:h-[calc(100dvh-5rem)]' : 'md:h-[calc(100dvh-5rem)]')}>
      <aside className='flex min-h-0 min-w-0 flex-col border-b md:border-b-0 md:border-r' aria-label='目录'>
        <h2 className='shrink-0 border-b px-4 py-3 text-sm font-semibold'>文件夹</h2>
        <ScrollArea className='min-h-0 flex-1' viewportClassName='p-1.5 [&>div]:!block'>
          <SidebarMenu aria-label='文件夹目录树'>
            <SidebarMenuItem {...dropProps(null)}>
              <SidebarMenuButton type='button' isActive={!parent || dropTarget === ROOT}
                aria-current={!parent ? 'location' : undefined} onClick={() => openFolder(null)}>
                <Home />
                <span>家目录</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            {folders.isPending ? Array.from({ length: 3 }, (_, index) => (
              <SidebarMenuItem key={index} className='flex h-8 items-center gap-2 px-2'>
                <Skeleton className='size-4' /><Skeleton className='h-4 w-24' />
              </SidebarMenuItem>
            )) : renderTree(ROOT)}
          </SidebarMenu>
        </ScrollArea>
      </aside>
      <div className={cn('grid min-h-0 min-w-0 grid-cols-1', preview && 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]')}>
      <section className={cn('flex min-h-0 min-w-0 flex-col', dropTarget === (parent ?? ROOT) && 'bg-accent/30')}
        aria-label='目录内容' {...dropProps(parent)}>
        <div className='grid shrink-0 gap-3 border-b p-3'>
          <Breadcrumb aria-label='当前目录'>
            <BreadcrumbList>
              <BreadcrumbItem>
                {parent ? <BreadcrumbLink href='#personal-files'>家目录</BreadcrumbLink> : <BreadcrumbPage>家目录</BreadcrumbPage>}
              </BreadcrumbItem>
              {path.map((item) => (
                <Fragment key={item.id}>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem className='min-w-0'>
                    {parent === item.id
                      ? <BreadcrumbPage title={item.name} className='max-w-44 truncate'>{item.name}</BreadcrumbPage>
                      : <BreadcrumbLink href={'#' + folderPath(item.id).slice(1)} title={item.name} className='max-w-44 truncate'>{item.name}</BreadcrumbLink>}
                  </BreadcrumbItem>
                </Fragment>
              ))}
            </BreadcrumbList>
          </Breadcrumb>
          <div className='flex flex-wrap items-center gap-2'>
            <div className='relative w-full max-w-60'>
              <Search aria-hidden='true' className='pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground' />
              <Input aria-label='搜索目录及子目录' placeholder='搜索目录及子目录' value={search} className='ps-9'
                onChange={(event) => { setSearch(event.target.value); setSelection([]) }} />
            </div>
            <Select value={sort} onValueChange={(value) => setSort(value as Sort)}>
              <SelectTrigger aria-label='排序字段'><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value='name'>按名称</SelectItem><SelectItem value='time'>按时间</SelectItem></SelectContent>
            </Select>
            <Button size='icon' variant='outline' aria-label={reverse ? '切换为升序' : '切换为降序'} title={reverse ? '降序' : '升序'}
              onClick={() => setReverse((current) => !current)}>{reverse ? <ArrowDown /> : <ArrowUp />}</Button>
            <Button size='icon' variant='outline' aria-label='刷新' title='刷新' onClick={refresh}>
              <RefreshCw className={listing.isFetching ? 'animate-spin' : undefined} />
            </Button>
            {writable && <div className='flex flex-wrap gap-2 sm:ms-auto'>
              <input ref={input} type='file' accept={personalUploadAccept} multiple hidden onChange={(event) => {
                transfers.add(Array.from(event.currentTarget.files ?? []), parent)
                event.currentTarget.value = ''
              }} />
              <Button variant='outline' onClick={() => setOperation({ kind: 'new' })} disabled={busy}><FolderPlus />新建文件夹</Button>
              <Button onClick={() => input.current?.click()} disabled={busy}><Upload />上传</Button>
            </div>}
          </div>
        </div>
        {selection.length > 0 && createPortal(
          <div role='toolbar' aria-label='文件批量操作'
            className='fixed bottom-6 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-xl border bg-background/95 p-2 shadow-xl backdrop-blur-lg'
            onKeyDown={event => { if (event.key === 'Escape') setSelection([]) }}>
            <Button size='icon-sm' variant='outline' className='rounded-full' aria-label='取消选择' title='取消选择'
              onClick={() => setSelection([])}><X /></Button>
            <Separator orientation='vertical' className='h-5' />
            <span className='flex items-center gap-1.5 whitespace-nowrap text-sm' aria-live='polite'>已选 <Badge>{selection.length}</Badge> 项</span>
            <Separator orientation='vertical' className='h-5' />
            <Button asChild size='sm' variant='outline'><a href={personalFiles.archive(selection)} download><Download />打包下载</a></Button>
            {writable && <>
              <Button size='sm' variant='outline' disabled={busy} onClick={() => setOperation({ kind: 'move', ids: selection })}><FolderInput />移动</Button>
              <Button size='sm' variant='destructive' disabled={busy} onClick={() => setOperation({ kind: 'delete', ids: selection })}><Trash2 />删除</Button>
            </>}
          </div>, document.body)}
        <ScrollArea className='min-h-0 flex-1' viewportClassName='p-1.5 [&>div]:!block'>
          <div className={cn('space-y-3 p-2', selection.length > 0 && 'pb-20')}>
            <Table aria-label='当前目录内容' aria-busy={listing.isFetching}>
              <TableHeader><TableRow>
                <TableHead className='w-10'>
                  <Checkbox aria-label='全选已加载项目' title={'全选已加载项目（最多 ' + MAX_SELECTION + ' 项）'}
                    checked={allChecked || (selectedRows > 0 ? 'indeterminate' : false)}
                    disabled={listing.isPending || !items.length || busy || (selection.length >= MAX_SELECTION && selectedRows === 0)}
                    onCheckedChange={toggleAllRows} />
                </TableHead>
                <TableHead>名称</TableHead><TableHead>修改时间</TableHead><TableHead>大小</TableHead><TableHead className='w-12 text-right'>操作</TableHead>
              </TableRow></TableHeader>
              <TableBody>{listing.isPending ? Array.from({ length: 4 }, (_, index) => (
                <TableRow key={index}>
                  <TableCell><Skeleton className='size-4' /></TableCell>
                  <TableCell className='w-full min-w-36'><div className='flex items-center gap-2'><Skeleton className='size-4' /><Skeleton className='h-4 w-32' /></div></TableCell>
                  <TableCell><Skeleton className='h-4 w-28' /></TableCell>
                  <TableCell><Skeleton className='h-4 w-12' /></TableCell>
                  <TableCell><Skeleton className='size-7' /></TableCell>
                </TableRow>
              )) : listing.isError && !items.length ? <TableRow><TableCell colSpan={5}><Button variant='outline' onClick={refresh}>重新加载目录</Button></TableCell></TableRow>
                : !items.length ? <TableRow><TableCell colSpan={5}><TableEmptyState /></TableCell></TableRow> : items.map((item) => {
                const checked = selectedIds.has(item.id)
                const isFolder = item.kind === 'folder'
                const location = query && item.parent_id !== parent
                  ? folderChain(byId, item.parent_id).slice(path.length).map((folder) => folder.name).join(' / ')
                  : ''
                return (
                  <ContextMenu key={item.id}>
                    <ContextMenuTrigger asChild>
                      <TableRow className={cn('cursor-default', checked && 'bg-muted',
                        isFolder && dropTarget === item.id && 'bg-accent')}
                        {...(isFolder ? dropProps(item.id) : {})}
                        draggable={writable && !busy} onDragStart={(event) => dragStart(event, item)} onDragEnd={dragEnd}>
                        <TableCell>
                          <Checkbox aria-label={'选择 ' + item.name} checked={checked}
                            disabled={!checked && selection.length >= MAX_SELECTION}
                            onCheckedChange={() => toggleSelection(item.id)} />
                        </TableCell>
                        <TableCell className='w-full min-w-36'>
                          <a href={isFolder ? '#' + folderPath(item.id).slice(1) : personalFiles.download(item.id)}
                            title={item.name} className='inline-flex max-w-full items-center gap-2 hover:underline'
                            draggable={false} onClick={isFolder ? undefined : (event) => {
                              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                              event.preventDefault()
                              setPreviewed(item)
                            }}>
                            {isFolder ? <Folder className='size-4 shrink-0 text-blue-500' /> : <FileTypeIcon file={item} />}
                            <span className='min-w-0 break-all'>{item.name}</span>
                          </a>
                          {location && <div className='break-words text-xs text-muted-foreground' title={location}>{location}</div>}
                        </TableCell>
                        <TableCell className='whitespace-nowrap tabular-nums'>{formatTableDate(item.updated_at)}</TableCell>
                        <TableCell className='whitespace-nowrap text-muted-foreground'>{fileSize(item.size)}</TableCell>
                        <TableCell onClick={(event) => event.stopPropagation()}><EntryMenu item={item} writable={writable} onEdit={setOperation} onAddToKnowledge={openKnowledgeDialog} /></TableCell>
                      </TableRow>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <EntryMenuItems item={item} writable={writable} onEdit={setOperation}
                        onAddToKnowledge={openKnowledgeDialog} MenuItem={ContextMenuItem} />
                    </ContextMenuContent>
                  </ContextMenu>
                )
              })}</TableBody>
            </Table>
            <TablePagination {...paging} hasNext={listing.data?.next_offset != null} pending={listing.isFetching} />
          </div>
        </ScrollArea>
        {transfers.items.length > 0 && <ScrollArea className='max-h-40 shrink-0 border-t' viewportClassName='max-h-40 p-2 [&>div]:!block'>
          {transfers.items.map((item) => <div key={item.record.requestId} className='flex min-w-0 items-center gap-3 p-1 text-xs'>
            <span title={item.file.name} className='min-w-0 flex-1 truncate'>{item.file.name}</span>
            <Progress value={item.progress} aria-label='上传进度' className='w-20' />
            <span className='shrink-0 text-muted-foreground'>{item.status === 'completed' ? '已上传' : item.status === 'failed' ? '失败' : item.progress + '%'}</span>
            {item.status === 'failed' && <Button variant='outline' size='sm' onClick={() => transfers.retry(item.record.requestId)}>重试</Button>}
            <Button variant='ghost' size='icon-xs' aria-label={item.status === 'completed' ? '清除上传记录' : '取消上传'}
              onClick={() => transfers.dismiss(item.record.requestId)}><X /></Button>
          </div>)}
        </ScrollArea>}
      </section>
      {preview && <aside aria-label='文件预览' className='flex min-h-[24rem] min-w-0 flex-col border-t lg:min-h-0 lg:border-l lg:border-t-0'>
        <header className='flex shrink-0 items-center gap-2 border-b px-3 py-2'>
          <FileTypeIcon file={preview} />
          <h2 className='min-w-0 flex-1 truncate text-sm font-medium' title={preview.name}>{preview.name}</h2>
          <Button size='icon-sm' variant='ghost' title='关闭预览' aria-label='关闭预览' onClick={() => setPreviewed(null)}><X /></Button>
        </header>
        <div className='min-h-0 min-w-0 flex-1 overflow-hidden p-2'>
          <Suspense fallback={<FilePreviewSkeleton />}>
            <FilePreview key={preview.id} source={{ name: preview.name, size: preview.size ?? 0, url: personalFiles.download(preview.id) }} showDownload />
          </Suspense>
        </div>
      </aside>}
      </div>
      {knowledgeFile && <AddToKnowledgeDialog file={knowledgeFile} close={() => setKnowledgeFile(null)} />}
      {operation && <FileDialog operation={operation} folders={byId} parent={parent} busy={busy}
        close={() => setOperation(null)} save={(value) => void save(value)} />}
    </div>
  )
}

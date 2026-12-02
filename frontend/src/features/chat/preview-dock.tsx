import { useQuery } from '@tanstack/react-query'
import {
  File as GenericFileIcon, FileArchive, FileAudio, FileCode, FileDown, FileImage, FileSpreadsheet,
  FileText, FileType, FileVideo, FolderOpen, Globe, Plus, X, type LucideIcon,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Item, ItemContent, ItemMedia, ItemTitle } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import type { ChatFile } from './api'

type PreviewFile = ChatFile & { url: string }
type PreviewTab =
  | { id: 'new'; kind: 'new'; title: string }
  | { id: 'browser'; kind: 'browser'; title: string }
  | { id: 'directory'; kind: 'directory'; title: string }
  | { id: string; kind: 'file'; title: string; file: PreviewFile }

export type DockState = { open: boolean; active?: string; tabs: PreviewTab[] }

export const emptyDock: DockState = { open: false, tabs: [] }
export const guideTab: PreviewTab = { id: 'new', kind: 'new', title: '新标签页' }
const browserTab: PreviewTab = { id: 'browser', kind: 'browser', title: '浏览器调用' }
export const directoryTab: PreviewTab = { id: 'directory', kind: 'directory', title: '文件目录' }
const guideEntries = [
  { tab: browserTab, label: '浏览器调用', icon: Globe },
  { tab: directoryTab, label: '会话附件', icon: FolderOpen },
]

export function openTab(dock: DockState, tab: PreviewTab, replaceGuide = false): DockState {
  const alreadyOpen = dock.tabs.some((item) => item.id === tab.id)
  const guideIndex = replaceGuide && tab.kind !== 'new' ? dock.tabs.findIndex((item) => item.kind === 'new') : -1
  let tabs = dock.tabs
  if (guideIndex >= 0) {
    tabs = alreadyOpen ? tabs.filter((item) => item.kind !== 'new') :
      tabs.map((item, index) => index === guideIndex ? tab : item)
  } else if (!alreadyOpen) {
    tabs = [...tabs, tab]
  }
  return { open: true, active: tab.id, tabs }
}

export function closeTab(dock: DockState, id: string): DockState {
  const index = dock.tabs.findIndex((tab) => tab.id === id)
  if (index < 0) return dock
  const tabs = dock.tabs.filter((tab) => tab.id !== id)
  return {
    open: tabs.length > 0,
    active: dock.active === id ? (tabs[index] ?? tabs[index - 1])?.id : dock.active,
    tabs,
  }
}

export function fileTab(file: PreviewFile): PreviewTab {
  return { id: 'file:' + file.id, kind: 'file', title: file.name, file }
}

const iconsByExtension = new Map<string, LucideIcon>(Object.entries({
  pdf: FileType,
  csv: FileSpreadsheet, tsv: FileSpreadsheet, xls: FileSpreadsheet, xlsx: FileSpreadsheet, ods: FileSpreadsheet,
  doc: FileText, docx: FileText, odt: FileText, txt: FileText, md: FileText, rtf: FileText, log: FileText,
  png: FileImage, jpg: FileImage, jpeg: FileImage, gif: FileImage, webp: FileImage, svg: FileImage, bmp: FileImage,
  json: FileCode, xml: FileCode, html: FileCode, js: FileCode, ts: FileCode, css: FileCode, yaml: FileCode, yml: FileCode,
  zip: FileArchive, tar: FileArchive, gz: FileArchive, rar: FileArchive, '7z': FileArchive,
}))

function FileTypeIcon({ file, className }: { file: ChatFile; className?: string }) {
  const extension = file.name.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? ''
  const type = file.content_type.split('/')[0]
  const Icon = iconsByExtension.get(extension) ?? (
    type === 'image' ? FileImage : type === 'audio' ? FileAudio : type === 'video' ? FileVideo : type === 'text' ? FileText : GenericFileIcon
  )
  return <Icon aria-hidden='true' className={className} />
}

const FilePreview = lazy(() => import('@/components/file-preview').then((module) => ({ default: module.FilePreview })))
const maxPreviewSize = 8 * 1024 ** 2
const previewTypes = new Map(Object.entries({
  txt: 'text/plain', json: 'application/json', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
}))

type Props = {
  dock: DockState
  files: PreviewFile[]
  canReadFiles: boolean
  canLoadOlder: boolean
  loadingOlder: boolean
  onLoadOlder: () => void
  onChange: (update: (current: DockState) => DockState) => void
  onReturnFocus: () => void
}

export function PreviewDock({ dock, files, canReadFiles, canLoadOlder, loadingOlder, onLoadOlder, onChange, onReturnFocus }: Props) {
  const strip = useRef<HTMLDivElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const tab = strip.current?.querySelector('[role="tab"][data-state="active"]')
    tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [dock.active])

  function close(id: string, restoreFocus: boolean) {
    onChange((current) => closeTab(current, id))
    if (restoreFocus) requestAnimationFrame(() => {
      const target = strip.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]') ?? addButton.current
      if (target) target.focus()
      else onReturnFocus()
    })
  }

  return (
    <aside id='chat-call-preview' aria-label='右侧标签页' className='flex h-full min-h-0 min-w-0 flex-col bg-background'>
      <Tabs value={dock.active ?? ''} onValueChange={(active) => onChange((current) => ({ ...current, active }))}
        className='min-h-0 min-w-0 flex-1 gap-0'>
        <div className='flex min-h-10 min-w-0 shrink-0 items-center border-b px-1'>
          <ScrollArea orientation='horizontal' className='min-w-0 flex-1'
            viewportClassName='!overflow-y-hidden' ref={strip}>
            <TabsList aria-label='预览标签页' className='h-9 min-w-max justify-start gap-1 rounded-none bg-transparent px-1 py-0.5'>
              {dock.tabs.map((tab) => (
                <div key={tab.id} className={cn('flex min-w-0 max-w-48 shrink-0 items-center rounded-md',
                  dock.active === tab.id && 'bg-muted')}>
                  <TabsTrigger value={tab.id} title={tab.title}
                    className='h-8 min-w-0 justify-start px-2 text-xs data-[state=active]:bg-transparent data-[state=active]:shadow-none'
                    onKeyDown={(event) => {
                      if (event.key !== 'Delete') return
                      event.preventDefault()
                      close(tab.id, true)
                    }}>
                    {tab.kind === 'file' && <FileTypeIcon file={tab.file} className='size-3.5' />}
                    {tab.kind === 'browser' && <Globe className='size-3.5' />}
                    {tab.kind === 'directory' && <FolderOpen className='size-3.5' />}
                    <span className='min-w-0 truncate'>{tab.title}</span>
                  </TabsTrigger>
                  <Button type='button' variant='ghost' size='icon-xs' className='me-0.5 shrink-0'
                    tabIndex={-1} aria-label={'关闭标签页 ' + tab.title}
                    title={'关闭 ' + tab.title} onClick={() => close(tab.id, false)}><X /></Button>
                </div>
              ))}
            </TabsList>
          </ScrollArea>
          <Button ref={addButton} type='button' size='icon-sm' variant='ghost' aria-label='新建标签页'
            title='新建标签页' onClick={() => onChange((current) => openTab(current, guideTab))}><Plus /></Button>
          <Button type='button' size='icon-sm' variant='ghost' aria-label='收起右侧面板'
            title='收起右侧面板' onClick={() => {
              onChange((current) => ({ ...current, open: false }))
              onReturnFocus()
            }}><X /></Button>
        </div>
        {dock.tabs.map((tab) => (
          <TabsContent key={tab.id} value={tab.id} className='min-h-0 min-w-0 overflow-hidden'>
            <ScrollArea className='h-full min-w-0' viewportClassName='[&>div]:!block'>
              <div className='min-w-0 p-3'>
                {tab.kind === 'file' && canReadFiles && <AttachmentPreview file={tab.file} />}
                {tab.kind === 'browser' && <p className='text-sm text-muted-foreground'>暂无浏览器调用记录。</p>}
                {tab.kind === 'new' && (
                  <div className='space-y-2'>
                    {guideEntries.map(({ tab: entry, label, icon: Icon }) => (
                      <Item key={entry.id} size='sm' variant='outline' asChild className='w-full text-start hover:bg-accent'>
                        <button type='button' onClick={() => onChange((current) => openTab(current, entry, true))}>
                          <ItemMedia><Icon className='size-4' /></ItemMedia>
                          <ItemContent><ItemTitle>{label}</ItemTitle></ItemContent>
                        </button>
                      </Item>
                    ))}
                  </div>
                )}
                {tab.kind === 'directory' && (
                  <div className='space-y-2'>
                    {!canReadFiles && <p className='text-sm text-muted-foreground'>当前角色无查看附件的权限。</p>}
                    {canReadFiles && !files.length && !canLoadOlder && <p className='text-sm text-muted-foreground'>本会话暂无附件。</p>}
                    {canReadFiles && files.map((file) => (
                      <Item key={file.id} size='sm' asChild className='w-full min-w-0 flex-nowrap text-start hover:bg-accent'>
                        <button type='button' title={file.name} onClick={() => onChange((current) => openTab(current, fileTab(file)))}>
                          <ItemMedia><FileTypeIcon file={file} className='size-4' /></ItemMedia>
                          <ItemContent className='min-w-0'><ItemTitle className='block w-full truncate'>{file.name}</ItemTitle></ItemContent>
                        </button>
                      </Item>
                    ))}
                    {canReadFiles && canLoadOlder && (
                      <Button type='button' size='sm' variant='ghost' disabled={loadingOlder} onClick={onLoadOlder}>
                        {loadingOlder ? '正在查找…' : '查找更早的附件'}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </ScrollArea>
          </TabsContent>
        ))}
      </Tabs>
    </aside>
  )
}

function AttachmentPreview({ file }: { file: PreviewFile }) {
  const mediaType = previewTypes.get(file.name.split('.').pop()?.toLowerCase() ?? '')
  const supported = Boolean(mediaType && file.size <= maxPreviewSize)
  const preview = useQuery({
    queryKey: ['chat-attachment', file.url],
    enabled: supported,
    retry: false,
    staleTime: 30_000,
    gcTime: 30_000,
    queryFn: async ({ signal }) => {
      const response = await fetch(file.url, { credentials: 'same-origin', signal })
      if (!response.ok) throw new Error('附件预览加载失败')
      return new File([await response.blob()], file.name, { type: mediaType })
    },
  })
  useEffect(() => { if (preview.error) toast.error(preview.error.message) }, [preview.error])
  return (
    <div className='min-w-0 space-y-3'>
      <div className='flex items-center justify-between gap-2'>
        <span className='min-w-0 truncate text-sm font-medium' title={file.name}>{file.name}</span>
        <Button asChild size='sm' variant='outline'><a href={file.url}><FileDown />下载</a></Button>
      </div>
      {!supported && <p className='text-sm text-muted-foreground'>此文件可下载查看。</p>}
      {supported && preview.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载预览…</p>}
      {preview.isError && <Button size='sm' variant='ghost' onClick={() => void preview.refetch()}>重新加载预览</Button>}
      {preview.data && (
        <Suspense fallback={<p role='status' className='text-sm text-muted-foreground'>正在打开预览…</p>}>
          <FilePreview initialFile={preview.data} readOnly />
        </Suspense>
      )}
    </div>
  )
}

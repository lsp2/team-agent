import { imagePlugin, officePlugin, pdfPlugin, textPlugin, type PreviewToolbarRenderContext } from '@open-file-viewer/core'
import '@open-file-viewer/core/style.css'
import './file-preview-layout.css'
import { FileViewer } from '@open-file-viewer/react'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, Download, FileCode2, FileQuestion, Maximize, Minimize, Minus, Plus, RotateCcw, RotateCw, Search } from 'lucide-react'
import { useCallback, useState, type ReactElement } from 'react'
import { toast } from 'sonner'
import { codeLanguages, fileExtension, mimeByExtension } from '@/lib/file-formats'
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import {
  CodeBlock, CodeBlockActions, CodeBlockCopyButton, CodeBlockFilename, CodeBlockHeader, CodeBlockTitle,
} from '@/components/ai-elements/code-block'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { FilePreviewFrame, FilePreviewSkeleton } from './file-preview-feedback'

const pdfAssets = import.meta.env.BASE_URL + 'file-viewer/pdf/'
const pdfOptions = {
  workerSrc: pdfWorkerUrl,
  legacyWorkerSrc: pdfWorkerUrl,
  compatibilityMode: 'legacy',
  webFallbackScripts: 'never',
  cMapUrl: pdfAssets + 'cmaps/',
  cMapPacked: true,
  standardFontDataUrl: pdfAssets + 'standard_fonts/',
  wasmUrl: pdfAssets + 'wasm/',
} as const
const plugins = [pdfPlugin(pdfOptions), officePlugin({ pdf: pdfOptions }), imagePlugin(), textPlugin()]
const toolbar = { download: false, print: false }
const maxCodePreviewBytes = 256 * 1024
const maxPreviewBytes = 16 * 1024 ** 2

type PreviewSource = { name: string; url: string; size: number }

function decodeSource(bytes: Uint8Array, truncated: boolean) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes, { stream: truncated })
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes, { stream: truncated })
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated })
  } catch {
    return new TextDecoder('gb18030').decode(bytes, { stream: truncated })
  }
}

export function FilePreview({ source, showDownload = false, fallback }: {
  source: PreviewSource
  showDownload?: boolean
  fallback?: ReactElement
}) {
  const downloadUrl = showDownload ? source.url : undefined
  const extension = fileExtension(source.name)
  const language = codeLanguages.get(extension)
  const mime = mimeByExtension.get(extension)
  const supported = Boolean((mime || language) && source.size <= maxPreviewBytes)
  const preview = useQuery({
    queryKey: ['protected-file-preview', source.url, source.name, source.size],
    enabled: supported,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const response = await fetch(source.url, { credentials: 'same-origin', cache: 'no-store', signal })
      if (!response.ok) {
        throw new Error(response.status === 401 || response.status === 403 || response.status === 404
          ? '文件不可用或当前账号没有预览权限。' : '暂时无法加载文件。')
      }
      const data = await response.blob()
      if (data.size > maxPreviewBytes) throw new Error('文件超过在线预览上限。')
      if (language) {
        const truncated = data.size > maxCodePreviewBytes
        const bytes = new Uint8Array(await data.slice(0, maxCodePreviewBytes).arrayBuffer())
        return { code: decodeSource(bytes, truncated), truncated, language }
      }
      return new File([data], source.name, { type: mime })
    },
  })

  if (!supported) {
    return (
      <FilePreviewFrame>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant='icon'><FileQuestion /></EmptyMedia>
            <EmptyTitle>暂无在线预览</EmptyTitle>
            <EmptyDescription>
              {language || mime ? '文件超过在线预览上限，可下载原文件查看。' : '可下载原文件查看此格式。'}
            </EmptyDescription>
          </EmptyHeader>
          {downloadUrl && <EmptyContent><PreviewDownload url={downloadUrl} /></EmptyContent>}
        </Empty>
      </FilePreviewFrame>
    )
  }
  if (preview.isError) {
    return (
      <FilePreviewFrame>
        <PreviewError message={preview.error.message} retry={() => void preview.refetch()} downloadUrl={downloadUrl} />
      </FilePreviewFrame>
    )
  }
  if (preview.data === undefined) return fallback ?? <FilePreviewSkeleton />

  if (!(preview.data instanceof File)) {
    const { code, truncated, language } = preview.data
    return (
      <FilePreviewFrame aria-label={'预览 ' + source.name}>
        <CodeBlock code={code} language={language} showLineNumbers
          className='flex h-full min-h-0 min-w-0 flex-col rounded-none border-0'>
          <CodeBlockHeader className='shrink-0 gap-2 bg-muted'>
            <CodeBlockTitle className='min-w-0'>
              <FileCode2 className='size-4 shrink-0' />
              <CodeBlockFilename className='truncate' title={source.name}>{source.name}</CodeBlockFilename>
            </CodeBlockTitle>
            <CodeBlockActions>
              {truncated && <Badge variant='outline'>部分内容</Badge>}
              <CodeBlockCopyButton type='button' aria-label='复制预览文本' title='复制预览文本'
                onError={() => copyPreviewText(code)} />
              {downloadUrl && <PreviewDownload url={downloadUrl} iconOnly />}
            </CodeBlockActions>
          </CodeBlockHeader>
        </CodeBlock>
      </FilePreviewFrame>
    )
  }
  return <DocumentPreview key={source.url} file={preview.data} downloadUrl={downloadUrl} />
}

function PreviewDownload({ url, iconOnly = false }: { url: string; iconOnly?: boolean }) {
  return (
    <Button asChild variant={iconOnly ? 'ghost' : 'outline'} size={iconOnly ? 'icon-sm' : 'sm'}>
      <a href={url} aria-label='下载原文件' title='下载原文件'><Download />{!iconOnly && '下载原文件'}</a>
    </Button>
  )
}

function PreviewError({ message, retry, downloadUrl }: { message: string; retry: () => void; downloadUrl?: string }) {
  return (
    <Alert className='grid-cols-[1rem_1fr] rounded-none border-0'>
      <AlertCircle />
      <AlertTitle>无法预览文件</AlertTitle>
      <AlertDescription>
        <p>{message}</p>
        <div className='flex flex-wrap items-center gap-2'>
          <Button type='button' size='sm' variant='outline' onClick={retry}>重试预览</Button>
          {downloadUrl && <PreviewDownload url={downloadUrl} />}
        </div>
      </AlertDescription>
    </Alert>
  )
}

function DocumentPreview({ file, downloadUrl }: { file: File; downloadUrl?: string }) {
  const [failure, setFailure] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const onError = useCallback(() => setFailure(true), [])
  const renderToolbar = useCallback((context: PreviewToolbarRenderContext) => (
    <PreviewToolbar context={context} downloadUrl={downloadUrl} />
  ), [downloadUrl])
  return (
    <FilePreviewFrame aria-label={'预览 ' + file.name}>
      {failure ? (
        <PreviewError message='此文件暂时无法在线打开，可下载原文件查看。' downloadUrl={downloadUrl} retry={() => {
          setAttempt((value) => value + 1)
          setFailure(false)
        }} />
      ) : (
        <div className='relative h-full min-h-40 min-w-0'>
          <FileViewer key={attempt} file={file} fileName={file.name} mimeType={file.type} width='100%' height='100%'
            className='agent-file-preview absolute inset-0 h-full min-h-0 [&.ofv-root]:border-0 [&_.ofv-toolbar]:block [&_.ofv-toolbar]:min-h-0 [&_.ofv-toolbar]:bg-background [&_.ofv-toolbar]:p-1'
            fit='contain' theme='light' locale='zh-CN' plugins={plugins} toolbar={toolbar}
            renderToolbar={renderToolbar} onError={onError} onUnsupported={onError} />
        </div>
      )}
    </FilePreviewFrame>
  )
}

const rotationControls = [
  { command: 'rotate-left', label: '向左旋转', icon: RotateCcw },
  { command: 'rotate-right', label: '向右旋转', icon: RotateCw },
] as const

function zoomRange(context: PreviewToolbarRenderContext): {min: number; max: number; step: number} | {min: number; max: number; factor: number} {
  // These are the native limits and increments of the installed preview plugins.
  if (context.file?.mimeType.startsWith('image/')) return { min: 10, max: 800, step: 25 }
  if (context.viewport.querySelector('.ofv-pdf-viewer')) return { min: 25, max: 400, step: 15 }
  if (context.viewport.querySelector('.ofv-office')) return { min: 50, max: 300, step: 12 }
  return { min: 50, max: 300, factor: 1.15 }
}

function PreviewZoom({ context }: { context: PreviewToolbarRenderContext }) {
  const [draft, setDraft] = useState<number | null>(null)
  const current = Math.round((context.zoom ?? 1) * 100)
  const range = zoomRange(context)
  const canOut = context.canCommand('zoom-out')
  const canIn = context.canCommand('zoom-in')
  const canReset = context.canCommand('zoom-reset')

  function commit(target: number, keyboard: boolean) {
    setDraft(null)
    if (target === current) return
    const command = target > current ? 'zoom-in' : 'zoom-out'
    if (!context.canCommand(command)) return
    const distance = "factor" in range
      ? Math.abs(Math.log(target / current) / Math.log(range.factor))
      : Math.abs(target - current) / range.step
    const boundary = target === range.min || target === range.max
    // The toolbar's setZoom only updates its label. Use the renderer commands
    // to keep scaling, scrolling, page rendering and rotation behavior intact.
    // Commit once after the drag, snapping to the closest native zoom level.
    const count = Math.min(32, boundary ? Math.ceil(distance - 0.0001) : Math.max(keyboard ? 1 : 0, Math.round(distance)))
    for (let index = 0; index < count; index++) {
      if (context.command(command) === false) break
    }
  }

  if (!canOut && !canIn && !canReset) return null
  return <div className='flex shrink-0 items-center gap-1'>
    {canOut && <Button type='button' variant='ghost' size='icon-sm' aria-label='缩小' title='缩小'
      disabled={current <= range.min} onClick={() => context.command('zoom-out')}><Minus /></Button>}
    {canOut && canIn && <div className='w-24 shrink-0'>
      <Slider min={range.min} max={range.max} step={1} largeStep={'step' in range ? range.step : 15}
        value={[draft ?? Math.min(range.max, Math.max(range.min, current))]} thumbLabel='文件缩放'
        onValueChange={value => setDraft(typeof value === 'number' ? value : value[0])}
        onValueCommitted={(value, details) => commit(typeof value === 'number' ? value : value[0], details.reason === 'keyboard')} />
    </div>}

    {canIn && <Button type='button' variant='ghost' size='icon-sm' aria-label='放大' title='放大'
      disabled={current >= range.max} onClick={() => context.command('zoom-in')}><Plus /></Button>}
    {canReset && <Button type='button' variant='ghost' size='sm' aria-label='重置缩放' title='重置缩放'
      onClick={() => context.command('zoom-reset')}><span className='inline-block w-10 text-center tabular-nums'>{draft === null ? context.zoomLabel || '100%' : draft + '%'}</span></Button>}
  </div>
}

function PreviewToolbar({ context, downloadUrl }: { context: PreviewToolbarRenderContext; downloadUrl?: string }) {
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<number>()
  if (!context.file) return null
  const canSearch = !context.file.mimeType.startsWith('image/')
  return (
    <div className='flex w-full flex-wrap items-center gap-1 rounded-md bg-background p-1 text-foreground'>
      <PreviewZoom context={context} />
      {rotationControls.map(({ command, label, icon: Icon }) => context.canCommand(command) && (
        <Button key={command} type='button' variant='ghost' size='icon-sm'
          aria-label={label} title={label} onClick={() => context.command(command)}><Icon /></Button>
      ))}
      {canSearch && (
        <form role='search' className='flex min-w-0 flex-1 basis-32 items-center gap-1' onSubmit={(event) => {
          event.preventDefault()
          if (query.trim()) setMatches(context.search(query.trim()))
        }}>
          <Input type='search' aria-label='在文件中查找' placeholder='查找'
            value={query} onChange={(event) => {
              setQuery(event.target.value)
              setMatches(undefined)
              context.clearSearch()
            }} className='h-8 min-w-0 max-w-48' />
          <Button type='submit' variant='ghost' size='icon-sm' aria-label='查找' title='查找' disabled={!query.trim()}><Search /></Button>
          {matches !== undefined && <span role='status' className='shrink-0 text-xs tabular-nums text-muted-foreground'>{matches} 项</span>}
        </form>
      )}
      {downloadUrl ? <PreviewDownload url={downloadUrl} iconOnly /> : context.isFullscreen && (
        <Button type='button' variant='ghost' size='icon-sm' aria-label='下载原文件' title='下载原文件'
          onClick={context.download}><Download /></Button>
      )}
      <Button type='button' variant='ghost' size='icon-sm' className='ms-auto' aria-pressed={context.isFullscreen}
        aria-label={context.isFullscreen ? '退出全屏' : '全屏'} title={context.isFullscreen ? '退出全屏' : '全屏'}
        onClick={context.fullscreen}>{context.isFullscreen ? <Minimize /> : <Maximize />}</Button>
    </div>
  )
}

function copyPreviewText(text: string) {
  // Clipboard API is limited to secure contexts. The intranet also serves preview over HTTP.
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.className = 'fixed inset-0 -z-10 opacity-0'
  const focused = document.activeElement
  const root = focused?.closest('[role="dialog"]') ?? document.body
  root.appendChild(field)
  try {
    field.select()
    if (!document.execCommand('copy')) throw new Error('Copy unavailable')
    toast.success('已复制代码')
  } catch {
    toast.error('无法复制，请选中文本后手动复制')
  } finally {
    field.remove()
    if (focused instanceof HTMLElement) focused.focus()
  }
}

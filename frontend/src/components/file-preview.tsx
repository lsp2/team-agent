import { imagePlugin, officePlugin, pdfPlugin, textPlugin } from '@open-file-viewer/core'
import '@open-file-viewer/core/style.css'
import { FileViewer } from '@open-file-viewer/react'
import { useQuery } from '@tanstack/react-query'
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { Button } from '@/components/ui/button'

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
const maxPreviewBytes = 16 * 1024 ** 2
const mimeByExtension = new Map(Object.entries({
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  csv: 'text/csv', tsv: 'text/tab-separated-values',
  txt: 'text/plain', log: 'text/plain', md: 'text/markdown', json: 'application/json',
  xml: 'application/xml', yaml: 'text/yaml', yml: 'text/yaml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
}))

type PreviewSource = { name: string; url: string; size: number }

export function FilePreview({ source }: { source: PreviewSource }) {
  const extension = source.name.match(/\.([^.]+)$/)?.[1].toLowerCase()
  const mime = extension ? mimeByExtension.get(extension) : undefined
  const supported = Boolean(mime && source.size <= maxPreviewBytes)
  const preview = useQuery({
    queryKey: ['protected-file-preview', source.url],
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
      if (data.size > maxPreviewBytes) throw new Error('文件超过 16 MiB 在线预览上限。')
      return new File([data], source.name, { type: mime })
    },
  })

  if (!supported) {
    return (
      <p className='text-sm text-muted-foreground'>
        {mime ? '文件超过 16 MiB 在线预览上限，可下载查看。' : '此格式可下载查看。'}
      </p>
    )
  }
  if (preview.isError) {
    return (
      <div role='status' className='space-y-2 text-sm text-muted-foreground'>
        <p>{preview.error.message}</p>
        <Button type='button' size='sm' variant='outline' onClick={() => void preview.refetch()}>重试预览</Button>
      </div>
    )
  }
  if (!preview.data) return <p role='status' className='text-sm text-muted-foreground'>正在加载预览…</p>

  return (
    <section aria-label={'预览 ' + source.name} className='min-w-0 overflow-hidden rounded-lg border'>
      <FileViewer file={preview.data} fileName={source.name} mimeType={mime}
        width='100%' height='min(58dvh, 42rem)' fit='contain' theme='light' locale='zh-CN'
        plugins={plugins} toolbar={toolbar} />
    </section>
  )
}

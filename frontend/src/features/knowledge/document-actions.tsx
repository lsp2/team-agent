import { Download, Eye } from 'lucide-react'
import { lazy, Suspense } from 'react'
import { FilePreviewLoading } from '@/components/file-preview-feedback'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { libraryPath, type SearchHit } from './api'

const FilePreview = lazy(() => import('@/components/file-preview').then((module) => ({ default: module.FilePreview })))

export type PreviewSource = { name: string; size: number; url: string }

export function documentUrl(libraryId: string, documentId: string) {
  return '/api/v1' + libraryPath(libraryId) + '/documents/' + encodeURIComponent(documentId) + '/download'
}

export function previewSearchHit(hit: SearchHit): PreviewSource | undefined {
  if (!hit.library_id) return undefined
  return {
    name: hit.document_name ?? '文档',
    size: hit.document_size ?? 0,
    url: documentUrl(hit.library_id, hit.document_id),
  }
}

export function DocumentActions({ name, url, onPreview }: { name: string; url: string; onPreview: () => void }) {
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type='button' size='icon-sm' variant='ghost' aria-label={'预览 ' + name} onClick={onPreview}>
            <Eye aria-hidden='true' />
          </Button>
        </TooltipTrigger>
        <TooltipContent>预览</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button asChild size='icon-sm' variant='ghost'>
            <a href={url} aria-label={'下载 ' + name}><Download aria-hidden='true' /></a>
          </Button>
        </TooltipTrigger>
        <TooltipContent>下载</TooltipContent>
      </Tooltip>
    </>
  )
}

export function DocumentPreviewDialog({ source, onClose }: { source?: PreviewSource; onClose: () => void }) {
  return (
    <Dialog open={Boolean(source)} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className='flex max-h-[90vh] max-w-4xl flex-col'>
        <DialogHeader>
          <DialogTitle className='truncate'>{source?.name || '文件预览'}</DialogTitle>
          <DialogDescription>知识库文档</DialogDescription>
        </DialogHeader>
        {source && (
          <>
            <div className='h-[min(64vh,42rem)] min-h-0 min-w-0'>
              <Suspense fallback={<FilePreviewLoading />}>
                <FilePreview fallback={<FilePreviewLoading />} source={source} />
              </Suspense>
            </div>
            <DialogFooter><Button asChild variant='outline'><a href={source.url}>下载原文件</a></Button></DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

import { lazy, Suspense } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FilePreviewLoading } from '@/components/file-preview-feedback'

const FilePreview = lazy(() => import('@/components/file-preview').then(module => ({ default: module.FilePreview })))

export type SharedFileSource = { name: string; size: number; url: string }

export function MessengerFilePreview({ source, close }: { source: SharedFileSource; close: () => void }) {
  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className='sm:max-w-4xl h-[75dvh] grid-rows-[auto_minmax(0,1fr)]'>
        <DialogHeader>
          <DialogTitle className='truncate'>{source.name}</DialogTitle>
          <DialogDescription className='sr-only'>文件预览</DialogDescription>
        </DialogHeader>
        <div className='min-h-0 min-w-0 overflow-hidden'>
          <Suspense fallback={<FilePreviewLoading />}>
            <FilePreview fallback={<FilePreviewLoading />} key={source.url} source={source} showDownload />
          </Suspense>
        </div>
      </DialogContent>
    </Dialog>
  )
}

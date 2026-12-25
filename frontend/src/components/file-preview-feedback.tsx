import type { ComponentProps } from 'react'
import { LoadingIndicator } from '@/components/loading-indicator'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

export function FilePreviewFrame({ children, className, ...props }: ComponentProps<typeof Card>) {
  return (
    <Card className={cn('h-full min-h-0 min-w-0 overflow-hidden py-0', className)} {...props}>
      <CardContent className='min-h-0 min-w-0 flex-1 overflow-hidden px-0'>{children}</CardContent>
    </Card>
  )
}

export function FilePreviewSkeleton({ className }: { className?: string }) {
  return (
    <FilePreviewFrame role='status' aria-label='正在加载文件预览' className={className}>
      <div className='space-y-3 p-4'>
        <Skeleton className='h-8 w-40 motion-reduce:animate-none' />
        <Skeleton className='h-40 w-full motion-reduce:animate-none' />
      </div>
    </FilePreviewFrame>
  )
}

export function FilePreviewLoading() {
  return (
    <FilePreviewFrame>
      <LoadingIndicator className='h-full min-h-0' label='正在加载文件预览' />
    </FilePreviewFrame>
  )
}

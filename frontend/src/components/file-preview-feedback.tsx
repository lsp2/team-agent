import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

export function FilePreviewSkeleton({ className }: { className?: string }) {
  return (
    <div role='status' aria-label='正在加载文件预览' className={cn('space-y-3 rounded-lg border p-4', className)}>
      <Skeleton className='h-8 w-40 motion-reduce:animate-none' />
      <Skeleton className='h-40 w-full motion-reduce:animate-none' />
    </div>
  )
}

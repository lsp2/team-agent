import { cn } from '@/lib/utils'

type Props = {
  label: string
  compact?: boolean
  className?: string
}

export function LoadingIndicator({ label, compact, className }: Props) {
  return (
    <div role='status' className={cn('grid w-full place-items-center', compact ? 'min-h-14' : 'min-h-40', className)}>
      <span className='sr-only'>{label}</span>
      <span aria-hidden='true' className={cn('loading-wave flex items-center text-primary', compact ? 'h-4 gap-1' : 'h-6 gap-1.5')}>
        {[0, 1, 2, 3, 4].map(index => (
          <span key={index} className={cn('h-full rounded-full bg-current', compact ? 'w-0.5' : 'w-[3px]')}
            style={{ animationDelay: (index - 5) * 100 + 'ms' }} />
        ))}
      </span>
    </div>
  )
}

import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Table({ className, ...props }: ComponentProps<'table'>) {
  return (
    <div data-slot='table-container' className='relative w-full min-w-0 overflow-x-auto rounded-xl border bg-card'>
      <table data-slot='table' className={cn('w-full caption-bottom text-sm', className)} {...props} />
    </div>
  )
}

export function TableHeader({ className, ...props }: ComponentProps<'thead'>) {
  return <thead data-slot='table-header' className={cn('bg-muted [&_tr]:border-b', className)} {...props} />
}

export function TableBody({ className, ...props }: ComponentProps<'tbody'>) {
  return <tbody data-slot='table-body' className={cn('[&_tr:last-child]:border-0', className)} {...props} />
}

export function TableRow({ className, ...props }: ComponentProps<'tr'>) {
  return <tr data-slot='table-row' className={cn('border-b [tbody>&]:border-border/70 [tbody>&]:hover:bg-muted/80', className)} {...props} />
}

export function TableHead({ className, ...props }: ComponentProps<'th'>) {
  return <th data-slot='table-head' scope='col' className={cn('h-10 whitespace-nowrap px-3 text-start align-middle text-[13px] font-semibold text-secondary-foreground', className)} {...props} />
}

export function TableCell({ className, ...props }: ComponentProps<'td'>) {
  return <td data-slot='table-cell' className={cn('px-3 py-2 align-middle', className)} {...props} />
}

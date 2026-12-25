import type { ReactNode } from 'react'
import { cva } from 'class-variance-authority'

export const resourceCardVariants = cva(
  'w-full min-w-0 max-w-full gap-4 rounded-2xl border-0 py-5 shadow-surface',
  {
    variants: {
      interactive: {
        true: 'cursor-pointer transition-shadow duration-150 motion-reduce:transition-none hover:shadow-surface-hover',
      },
    },
  }
)

export function CardGrid({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className='w-full min-w-0 [container-type:inline-size]'>
      <div role='list' aria-label={label}
        className='grid min-w-0 auto-rows-fr grid-cols-1 gap-4 [@container_(min-width:37rem)]:grid-cols-2 [@container_(min-width:56rem)]:grid-cols-3 [@container_(min-width:75rem)]:grid-cols-4 [@container_(min-width:94rem)]:grid-cols-5'>
        {children}
      </div>
    </div>
  )
}

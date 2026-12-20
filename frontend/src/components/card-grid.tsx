import type { ReactNode } from 'react'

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

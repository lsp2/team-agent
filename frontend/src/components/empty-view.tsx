import { Inbox } from 'lucide-react'
import type { ReactNode } from 'react'

export function EmptyView({ text, icon }: { text: string; icon?: ReactNode }) {
  return (
    <div className='flex flex-col items-center justify-center gap-3 px-4 py-10 text-center text-sm text-muted-foreground'>
      <span className='grid size-10 place-items-center rounded-xl bg-muted'>
        {icon ?? <Inbox aria-hidden='true' className='size-5' />}
      </span>
      {text}
    </div>
  )
}

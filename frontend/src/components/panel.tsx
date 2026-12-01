import type { ReactNode } from 'react'
import { Card, CardContent, CardHeader } from '@/components/ui/card'

type PanelProps = {
  title: string
  action?: ReactNode
  children: ReactNode
}

export function Panel({ title, action, children }: PanelProps) {
  return (
    <Card className='min-w-0 gap-0 rounded-xl py-0 shadow-none'>
      <CardHeader className='flex flex-row items-center justify-between gap-3 px-5 py-4'>
        <h2 className='text-base font-semibold leading-6'>{title}</h2>
        {action}
      </CardHeader>
      <CardContent className='px-5 pb-5'>{children}</CardContent>
    </Card>
  )
}

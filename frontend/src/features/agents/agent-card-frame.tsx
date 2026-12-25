import type { MouseEventHandler, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { OverflowTags } from '@/components/overflow-tags'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ItemMedia } from '@/components/ui/item'
import { resourceCardVariants } from '@/components/card-grid'

type Props = {
  icon: LucideIcon
  heading: ReactNode
  status?: ReactNode
  menu?: ReactNode
  description?: string | null
  tags?: string[]
  children?: ReactNode
  interactive: boolean
  onClick: MouseEventHandler<HTMLDivElement>
}

export function AgentCardFrame({ icon: Icon, heading, status, menu, description, tags, children, interactive, onClick }: Props) {
  return (
    <Card role='listitem' className={resourceCardVariants({ interactive })} onClick={onClick}>
      <CardHeader className='flex min-w-0 flex-row items-center gap-3 px-5'>
        <ItemMedia variant='icon' className='size-11 rounded-xl border-transparent bg-secondary text-secondary-foreground' aria-hidden='true'>
          <Icon className='size-5' />
        </ItemMedia>
        <div className='min-w-0 flex-1 space-y-1'>
          <CardTitle className='min-w-0 text-base leading-snug'>{heading}</CardTitle>
          {status}
        </div>
        {menu && <div className='shrink-0 self-start'>{menu}</div>}
      </CardHeader>
      <CardContent className='flex w-full min-w-0 flex-1 flex-col gap-3 px-5'>
        <CardDescription className='line-clamp-2 h-10 min-w-0 break-words leading-5 text-secondary-foreground' title={description || undefined}>
          {description?.trim() || '无描述'}
        </CardDescription>
        {!!tags?.length && <OverflowTags tags={tags} />}
        {children}
      </CardContent>
    </Card>
  )
}

import { useId, type ReactNode } from 'react'
import { UsernameAvatar } from '@/components/username-avatar'
import {
  Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { formatTableDate } from '@/lib/table-date'
import { cn } from '@/lib/utils'

type CapabilityCardProps = {
  title: string
  description?: string
  creator?: string | null
  createdAt?: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
  children?: ReactNode
}

export function CapabilityCard({
  title, description, creator, createdAt, checked, disabled, onCheckedChange, children,
}: CapabilityCardProps) {
  const id = useId()

  return (
    <Card className={cn('min-w-0 gap-3 py-3 shadow-none border-border', !disabled && 'cursor-pointer', checked && 'border-primary/40 bg-accent/40')}
      onClick={(event) => {
        if (disabled || !(event.target instanceof Element) || event.target.closest('button, label, input, a')) return
        onCheckedChange(!checked)
      }}>
      <CardHeader className='grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto] gap-x-2 gap-y-1 px-3'>
        <CardTitle className='min-w-0 leading-snug'>
          <Label htmlFor={id} className={cn('block break-words leading-snug', !disabled && 'cursor-pointer')}>{title}</Label>
        </CardTitle>
        <CardAction className='row-span-1'>
          <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
        </CardAction>
        {description && <CardDescription className='col-span-2 break-words text-xs'>{description}</CardDescription>}
      </CardHeader>
      {children && <CardContent className='min-w-0 px-3'>{children}</CardContent>}
      {(creator !== undefined || createdAt) && (
        <CardFooter className='mt-auto flex-wrap items-center gap-2 border-t px-3 pt-2.5'>
          {creator !== undefined && <span className='flex min-w-0 items-center gap-2' title='创建者'>
            <UsernameAvatar username={creator || '未记录'} />
            <span className='max-w-36 truncate text-sm'>{creator || '未记录'}</span>
          </span>}
          {createdAt && <time className='text-xs text-muted-foreground' dateTime={createdAt}
            title='创建时间'>{formatTableDate(createdAt)}</time>}
        </CardFooter>
      )}
    </Card>
  )
}

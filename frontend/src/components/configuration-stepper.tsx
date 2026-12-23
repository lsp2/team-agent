import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'

export function ConfigurationStepper<T extends string>({ id, label, steps, step, onChange, disabled = false }: {
  id: string
  label: string
  steps: readonly { id: T; title: string; icon: LucideIcon }[]
  step: T
  onChange: (step: T) => void
  disabled?: boolean
}) {
  const stepIndex = steps.findIndex(item => item.id === step)
  return (
    <nav aria-label={label} className='shrink-0 px-4 pt-4 pb-2'>
      <ol className={cn('grid gap-2', steps.length === 2 ? 'grid-cols-2' : steps.length === 3 ? 'grid-cols-3' : 'grid-cols-4')}>
        {steps.map((item, index) => {
          const active = step === item.id
          const labelId = id + '-step-' + item.id
          return (
            <li key={item.id} className='relative flex min-w-0 flex-col items-center gap-2 text-center'>
              <Button type='button' variant={index <= stepIndex ? 'default' : 'outline'} size='icon'
                className={cn('relative z-10 rounded-full', active && 'ring-2 ring-ring ring-offset-2 ring-offset-background')}
                aria-current={active ? 'step' : undefined} aria-labelledby={labelId} disabled={disabled} onClick={() => onChange(item.id)}>
                <item.icon aria-hidden='true' />
              </Button>
              {index < steps.length - 1 && (
                <Separator className={cn('absolute left-[calc(50%+1.25rem)] right-[calc(-50%+0.75rem)] top-[1.0625rem] rounded-full data-[orientation=horizontal]:h-0.5 data-[orientation=horizontal]:w-auto',
                  index < stepIndex ? 'bg-primary' : 'bg-muted')} />
              )}
              <span id={labelId} className={cn('text-sm font-semibold', !active && 'text-muted-foreground')}>
                {item.title}
              </span>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

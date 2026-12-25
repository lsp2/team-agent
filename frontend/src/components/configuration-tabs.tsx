import type { ComponentProps, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'

type ConfigurationTabsProps = {
  label: string
  items: readonly { key: string; title: string; icon: LucideIcon }[]
  value: string
  onValueChange: (value: string) => void
  onListKeyDown?: ComponentProps<typeof TabsList>['onKeyDown']
  children: ReactNode
  className?: string
}

export function ConfigurationTabs({
  label, items, value, onValueChange, onListKeyDown, children, className,
}: ConfigurationTabsProps) {
  const mobile = useIsMobile()

  return (
    <Tabs orientation={mobile ? 'horizontal' : 'vertical'} value={value} onValueChange={onValueChange}
      className={cn('grid min-h-0 min-w-0 flex-1 gap-3 md:gap-4',
        mobile ? 'grid-cols-1 grid-rows-[auto_minmax(0,1fr)]' : 'grid-cols-[7.5rem_minmax(0,1fr)] grid-rows-1',
        className)}>
      <TabsList aria-label={label} onKeyDown={onListKeyDown}
        className={cn('w-full self-start gap-1 rounded-xl p-1',
          mobile && 'grid auto-cols-fr grid-flow-col group-data-[orientation=horizontal]/tabs:h-auto')}>
        {items.map(({ key, title, icon: Icon }) => (
          <TabsTrigger key={key} value={key}
            className='h-9 min-w-0 flex-none gap-2 rounded-lg px-1 hover:bg-background/60 data-[state=active]:hover:bg-background data-[state=active]:[&>svg]:text-primary md:px-3'>
            {!mobile && <Icon aria-hidden='true' />}
            {title}
          </TabsTrigger>
        ))}
      </TabsList>
      {children}
    </Tabs>
  )
}

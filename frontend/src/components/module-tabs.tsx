import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

type ModuleTabsProps = {
  labels: string[]
  value: string
  onChange: (value: string) => void
}

export function ModuleTabs({ labels, value, onChange }: ModuleTabsProps) {
  return (
    <Tabs value={value} onValueChange={onChange} className='min-w-0 shrink-0'>
      <ScrollArea orientation='horizontal' className='-m-1.5 min-w-0' viewportClassName='p-1.5'>
        <TabsList>
          {labels.map((label) => <TabsTrigger key={label} value={label}>{label}</TabsTrigger>)}
        </TabsList>
      </ScrollArea>
    </Tabs>
  )
}

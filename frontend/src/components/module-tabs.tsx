import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

type ModuleTabsProps = {
  labels: string[]
  value: string
  onChange: (value: string) => void
}

export function ModuleTabs({ labels, value, onChange }: ModuleTabsProps) {
  return (
    <Tabs value={value} onValueChange={onChange} className='min-w-0 overflow-x-auto'>
      <TabsList>
        {labels.map((label) => <TabsTrigger key={label} value={label}>{label}</TabsTrigger>)}
      </TabsList>
    </Tabs>
  )
}

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

type ModuleTabsProps = {
  labels: string[]
  value: string
  onChange: (value: string) => void
}

export function ModuleTabs({ labels, value, onChange }: ModuleTabsProps) {
  return (
    <Tabs value={value} onValueChange={onChange}>
      <TabsList className='h-auto w-full justify-start gap-1 overflow-x-auto rounded-none border-b bg-transparent px-3 pt-2'>
        {labels.map((label) => (
          <TabsTrigger
            key={label}
            value={label}
            className='flex-none rounded-none border-0 border-b-2 border-transparent px-3 py-2 text-muted-foreground shadow-none data-[state=active]:border-b-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none'
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}

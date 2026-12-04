import { Bot, Check, ChevronsUpDown } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { ChatAgent } from './api'
import { matchNames } from './skill-match'

const groups = [
  { visibility: 'private', label: '个人' },
  { visibility: 'team', label: '团队' },
] as const

export function ChatAgentPicker({ agents, value, unavailableName, loading, disabled, onSelect }: {
  agents: ChatAgent[]
  value: string
  unavailableName?: string
  loading: boolean
  disabled: boolean
  onSelect: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const term = query.trim()
  const results = term ? matchNames(agents, term) : agents.slice(0, 5)
  const active = agents.find((agent) => agent.id === value)
  const label = active?.name ?? (unavailableName ? unavailableName + '（不可用）' : loading ? '正在加载智能体' : '选择智能体')

  return (
    <Popover open={open && !disabled && !loading} onOpenChange={(next) => {
      setOpen(next)
      if (!next) setQuery('')
    }}>
      <PopoverTrigger asChild>
        <Button type='button' variant='ghost' disabled={disabled || loading}
          aria-label={active || unavailableName ? '选择智能体，当前为 ' + label : '选择智能体'}
          className='min-w-0 max-w-64 justify-start gap-2 px-2'>
          <Bot aria-hidden='true' className='size-5 text-primary' />
          <span className='truncate'>{label}</span>
          <ChevronsUpDown aria-hidden='true' className='text-muted-foreground' />
        </Button>
      </PopoverTrigger>
      <PopoverContent align='start' className='w-72 max-w-[var(--radix-popover-content-available-width)] overflow-hidden rounded-3xl border-border p-0 shadow-lg ring-1 ring-foreground/5'
        aria-label='选择智能体'>
        <Command shouldFilter={false} className='rounded-none bg-transparent'>
          <CommandInput aria-label='搜索智能体' placeholder='搜索智能体' maxLength={128}
            value={query} onValueChange={setQuery} className='focus-visible:outline-none' />
          <CommandList className='max-h-64'>
            {results.length === 0 && <CommandEmpty>无结果</CommandEmpty>}
            {groups.map(({ visibility, label }) => {
              const items = results.filter((item) => item.visibility === visibility)
              if (!items.length) return null
              return (
                <CommandGroup heading={label} key={visibility}>
                  {items.map((item) => (
                    <CommandItem value={item.id} key={item.id} onSelect={() => {
                      setOpen(false)
                      setQuery('')
                      if (item.id !== value) onSelect(item.id)
                    }} className='rounded-xl'>
                      <span className='flex min-w-0 flex-1 flex-col'>
                        <span className='truncate'>{item.name}</span>
                        {item.description && <span className='truncate text-xs text-muted-foreground'>{item.description}</span>}
                      </span>
                      {item.id === value && <><Check aria-hidden='true' /><span className='sr-only'>当前智能体</span></>}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

import { useQuery } from '@tanstack/react-query'
import { Check, ChevronsUpDown } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { searchGrantSubjects, type GrantSubject, type GrantSubjectType } from './api'

export function GrantSubjectPicker({ id, libraryId, subjectType, value, disabled, onChange }: {
  id: string
  libraryId: string
  subjectType: GrantSubjectType
  value: GrantSubject | null
  disabled: boolean
  onChange: (subject: GrantSubject) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [term, setTerm] = useState('')
  const search = query.trim()
  const label = subjectType === 'user' ? '用户' : '智能体'

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search), 180)
    return () => window.clearTimeout(timer)
  }, [search])

  const results = useQuery({
    queryKey: ['knowledge', libraryId, 'grant-subjects', subjectType, term],
    queryFn: ({ signal }) => searchGrantSubjects(libraryId, subjectType, term, signal),
    enabled: open && !disabled && search === term,
  })

  function close() {
    setOpen(false)
    setQuery('')
    setTerm('')
  }

  return (
    <Popover open={open && !disabled} onOpenChange={(next) => { if (next) setOpen(true); else close() }}>
      <PopoverTrigger asChild>
        <Button id={id} type='button' variant='outline' disabled={disabled} className='w-full min-w-0 justify-between border-input font-normal shadow-none hover:bg-background hover:text-foreground dark:hover:bg-input/30'>
          <span className='truncate'>{value?.name ?? '选择' + label}</span>
          <ChevronsUpDown aria-hidden='true' className='text-muted-foreground' />
        </Button>
      </PopoverTrigger>
      <PopoverContent align='start' className='w-[var(--radix-popover-trigger-width)] max-w-[var(--radix-popover-content-available-width)] border-input p-0 shadow-none'
        aria-label={'选择' + label}>
        <Command shouldFilter={false} disablePointerSelection>
          <CommandInput value={query} onValueChange={setQuery} maxLength={128} aria-label={'搜索' + label}
            placeholder={subjectType === 'user' ? '搜索用户名或显示名' : '搜索智能体名称'} className='focus-visible:outline-none' />
          <CommandList className='max-h-56'>
            {search !== term || results.isPending ? <p role='status' className='px-3 py-2 text-sm text-muted-foreground'>正在搜索…</p>
              : results.isError ? <Button type='button' variant='ghost' className='m-1' onClick={() => void results.refetch()}>重试搜索</Button>
              : results.data.items.length === 0 ? <CommandEmpty>无结果</CommandEmpty>
              : <CommandGroup>
                {results.data.items.map((subject) => {
                  const detail = subjectType === 'agent' ? (subject.detail === 'team' ? '团队' : subject.detail === 'private' ? '个人' : subject.detail) : subject.detail
                  return <CommandItem key={subject.id} value={subject.id} onSelect={() => { onChange(subject); close() }}>
                    <span className='flex min-w-0 flex-1 flex-col'>
                      <span className='truncate'>{subject.name}</span>
                      {detail !== subject.name && <span className='truncate text-xs text-muted-foreground'>{detail}</span>}
                    </span>
                    {subject.id === value?.id && <Check aria-label='已选' />}
                  </CommandItem>
                })}
              </CommandGroup>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

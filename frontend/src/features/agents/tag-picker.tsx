import { useState } from 'react'
import { Check, ChevronsUpDown, Plus, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Field, FieldLabel } from '@/components/ui/field'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

const maxTags = 100
const maxTagLength = 256

export function AgentTagPicker({ id, options, value, onChange, disabled }: {
  id: string
  options: string[]
  value: string[]
  onChange: (tags: string[]) => void
  disabled: boolean
}) {
  const [query, setQuery] = useState('')
  const term = query.trim()
  const normalized = term.toLowerCase()
  const tags = [...new Set([...options, ...value])]
  const matches = tags.filter((tag) => tag.toLowerCase().includes(normalized))
  const atLimit = value.length >= maxTags
  const canCreate = term.length > 0 && !atLimit && !tags.some((tag) => tag.toLowerCase() === normalized)

  function toggle(tag: string) {
    if (value.includes(tag)) onChange(value.filter((selected) => selected !== tag))
    else if (!atLimit) onChange([...value, tag])
  }

  return (
    <Field className='min-w-0 gap-1.5'>
      <FieldLabel htmlFor={id}>标签</FieldLabel>
      <Popover onOpenChange={(open) => { if (!open) setQuery('') }}>
        <PopoverTrigger asChild>
          <Button id={id} type='button' variant='outline' disabled={disabled} className='w-full justify-between font-normal'>
            选择或新增标签<ChevronsUpDown aria-hidden='true' className='opacity-50' />
          </Button>
        </PopoverTrigger>
        <PopoverContent align='start' className='w-56 max-w-[var(--radix-popover-content-available-width)] p-0'>
          <Command shouldFilter={false}>
            <CommandInput aria-label='搜索标签' placeholder='搜索' className='h-8 py-0 focus-visible:outline-none' value={query}
              onValueChange={setQuery} maxLength={maxTagLength} />
            <CommandList className='max-h-[min(11rem,calc(var(--radix-popover-content-available-height)-2rem))]'>
              <CommandEmpty className='py-3'>{atLimit ? '已达到 100 个标签上限' : '输入名称可新增标签'}</CommandEmpty>
              {matches.length > 0 && (
                <CommandGroup>
                  {matches.map((tag) => {
                    const checked = value.includes(tag)
                    return (
                      <CommandItem key={tag} value={'tag:' + tag} disabled={disabled || (atLimit && !checked)} onSelect={() => toggle(tag)}>
                        <span className='min-w-0 flex-1 break-all'>{tag}</span>
                        {checked && <><Check aria-hidden='true' /><span className='sr-only'>已添加</span></>}
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              )}
              {canCreate && (
                <CommandGroup>
                  <CommandItem value='create-tag' disabled={disabled} onSelect={() => { toggle(term); setQuery('') }}>
                    <Plus aria-hidden='true' /><span className='min-w-0 break-all'>新增「{term}」</span>
                  </CommandItem>
                </CommandGroup>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value.length > 0 && (
        <ul className='flex flex-wrap gap-1.5' aria-label='已选标签'>
          {value.map((tag) => (
            <li key={tag} className='min-w-0'>
              <Badge variant='secondary' className='max-w-full gap-1 whitespace-normal'>
                <span className='min-w-0 break-all'>{tag}</span>
                {!disabled && <Button type='button' variant='ghost' size='icon' className='size-5 shrink-0'
                  aria-label={'移除标签 ' + tag} onClick={() => toggle(tag)}><X aria-hidden='true' className='size-3' /></Button>}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </Field>
  )
}

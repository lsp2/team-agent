import { useState } from 'react'
import { Plus } from 'lucide-react'
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from '@/components/ui/combobox'
import { Field, FieldLabel } from '@/components/ui/field'

const defaultSuggestionCount = 5

export function AgentTagPicker({ id, options, value, onChange, disabled, maxTags = 100, maxTagLength = 256 }: {
  id: string
  options: string[]
  value: string[]
  onChange: (tags: string[]) => void
  disabled: boolean
  maxTags?: number
  maxTagLength?: number
}) {
  const anchor = useComboboxAnchor()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const term = query.trim()
  const normalized = term.toLowerCase()
  const tooLong = (tag: string) => Array.from(tag).length > maxTagLength
  const tags = [...new Set([...options.filter((tag) => !tooLong(tag)), ...value])]
  const exact = tags.find((tag) => tag.toLowerCase() === normalized)
  const limitReason = tooLong(term) ? '单个标签最多 ' + maxTagLength + ' 个字符' :
    value.length >= maxTags ? '最多选择 ' + maxTags + ' 个标签' : undefined
  const newTag = term && !exact && !limitReason ? term : undefined
  const matches = tags.filter((tag) => tag !== exact && tag.toLowerCase().includes(normalized))
  const firstMatch = exact ?? newTag
  const suggestions = term ? (firstMatch ? [firstMatch, ...matches] : matches) : tags.slice(0, defaultSuggestionCount)
  // Empty strings are never valid tags, so this disabled item can represent the limit notice.
  const items = limitReason ? [...tags, ''] : newTag ? [...tags, newTag] : tags
  const filteredItems = limitReason ? [''] : suggestions
  const hasSuggestions = filteredItems.length > 0

  return (
    <Field className='min-w-0 gap-1.5'>
      <FieldLabel htmlFor={id}>标签</FieldLabel>
      <Combobox multiple autoHighlight disabled={disabled} value={value} items={items}
        filteredItems={filteredItems} inputValue={query} onInputValueChange={setQuery}
        open={open && hasSuggestions}
        onOpenChange={(next, { reason }) => {
          if (!next || hasSuggestions || reason === 'input-change') setOpen(next)
        }}
        onValueChange={(next) => {
          const added = next.filter((tag) => !value.includes(tag))
          if (added.length && (limitReason || next.length > maxTags || added.some((tag) => !tag || tooLong(tag)))) return
          onChange(next)
          setQuery('')
        }}>
        <ComboboxChips ref={anchor} className='min-w-0'>
          <ComboboxValue>
            {value.map((tag) => (
              <ComboboxChip className='min-w-0 max-w-full' key={tag} showRemove={!disabled}>
                <span className='min-w-0 truncate' title={tag}>{tag}</span>
              </ComboboxChip>
            ))}
          </ComboboxValue>
          <ComboboxChipsInput id={id} className='h-6 min-w-[5rem] focus-visible:outline-none'
            placeholder={value.length ? '搜索' : '选择或新增标签'}
            onFocus={() => { if (hasSuggestions) setOpen(true) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (limitReason || !filteredItems.length) && !event.nativeEvent.isComposing && event.keyCode !== 229) event.preventDefault()
            }} />
        </ComboboxChips>
        {hasSuggestions && (
          <ComboboxContent anchor={anchor}>
            <ComboboxList className='max-h-[min(11rem,var(--available-height))]'>
              {(tag) => (
                <ComboboxItem key={tag} value={tag} disabled={Boolean(limitReason) || (!value.includes(tag) && tooLong(tag))}>
                  {!limitReason && tag === newTag && <Plus aria-hidden='true' />}
                  <span className='min-w-0 break-all'>{limitReason ?? (tag === newTag ? '新增「' + tag + '」' : tag)}</span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        )}
      </Combobox>
    </Field>
  )
}

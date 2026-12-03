import { useState } from 'react'
import { Plus } from 'lucide-react'
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from '@/components/ui/combobox'
import { Field, FieldLabel } from '@/components/ui/field'

const defaultSuggestionCount = 5
const maxTags = 100
const maxTagLength = 256

export function AgentTagPicker({ id, options, value, onChange, disabled }: {
  id: string
  options: string[]
  value: string[]
  onChange: (tags: string[]) => void
  disabled: boolean
}) {
  const anchor = useComboboxAnchor()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const term = query.trim()
  const normalized = term.toLowerCase()
  const tags = [...new Set([...options, ...value])]
  const exact = tags.find((tag) => tag.toLowerCase() === normalized)
  const atLimit = value.length >= maxTags
  const newTag = term && !exact && !atLimit ? term : undefined
  const matches = tags.filter((tag) => tag !== exact && tag.toLowerCase().includes(normalized))
  const firstMatch = exact ?? newTag
  const filteredItems = term ? (firstMatch ? [firstMatch, ...matches] : matches) : tags.slice(0, defaultSuggestionCount)
  const showLimit = term.length > 0 && atLimit && filteredItems.length === 0
  const hasSuggestions = filteredItems.length > 0 || showLimit

  return (
    <Field className='min-w-0 gap-1.5'>
      <FieldLabel htmlFor={id}>标签</FieldLabel>
      <Combobox multiple autoHighlight disabled={disabled} value={value} items={newTag ? [...tags, newTag] : tags}
        filteredItems={filteredItems} inputValue={query} onInputValueChange={setQuery}
        open={open && hasSuggestions}
        onOpenChange={(next, { reason }) => {
          if (!next || hasSuggestions || reason === 'input-change') setOpen(next)
        }}
        onValueChange={(tags) => {
          if (tags.length <= maxTags || tags.length < value.length) onChange(tags)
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
          <ComboboxChipsInput id={id} maxLength={maxTagLength} className='h-6 min-w-[5rem] focus-visible:outline-none'
            placeholder={value.length ? '搜索' : '选择或新增标签'}
            onFocus={() => { if (hasSuggestions) setOpen(true) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !filteredItems.length && !event.nativeEvent.isComposing) event.preventDefault()
            }} />
        </ComboboxChips>
        {hasSuggestions && (
          <ComboboxContent anchor={anchor}>
            {showLimit && <ComboboxEmpty>已达到 100 个标签上限</ComboboxEmpty>}
            <ComboboxList className='max-h-[min(11rem,var(--available-height))]'>
              {(tag) => (
                <ComboboxItem key={tag} value={tag} disabled={atLimit && !value.includes(tag)}>
                  {tag === newTag && <Plus aria-hidden='true' />}
                  <span className='min-w-0 break-all'>{tag === newTag ? '新增「' + tag + '」' : tag}</span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        )}
      </Combobox>
    </Field>
  )
}

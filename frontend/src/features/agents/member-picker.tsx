import { Fragment, useState } from 'react'
import { Bot, Plus, Search, X } from 'lucide-react'
import { ResourceCreator } from '@/components/username-avatar'
import { RequiredMark } from '@/components/required-mark'
import { ScopeBadge } from '@/components/scope-badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { FieldLegend, FieldSet } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { UserIdentity } from '@/components/user-display'

export type AgentMemberCandidate = {
  id: string
  name: string
  description: string
  visibility?: string
  tags: string[]
  creator?: UserIdentity | null
  creator_username?: string | null
}

export function AgentMemberPicker({ id, label, agents, eligible, value, onChange, readOnly = false,
  disabled = false, loading = false, error, onRetry, fallbackNames, maxMembers = 100 }: {
  id: string
  label: string
  agents: AgentMemberCandidate[]
  eligible: AgentMemberCandidate[]
  value: string[]
  onChange: (ids: string[]) => void
  readOnly?: boolean
  disabled?: boolean
  loading?: boolean
  error?: Error | null
  onRetry?: () => void
  fallbackNames?: Record<string, string>
  maxMembers?: number
}) {
  const [search, setSearch] = useState('')
  const byId = new Map(agents.map(agent => [agent.id, agent]))
  const availableIds = new Set(eligible.map(agent => agent.id))
  const selectedIds = new Set(value)
  const unavailable = value.filter(id => !availableIds.has(id))
  const term = search.trim().toLocaleLowerCase()
  const candidates = term ? eligible.filter(expert => !selectedIds.has(expert.id) &&
    [expert.name, expert.description, ...(expert.tags ?? [])].some(value => value.toLocaleLowerCase().includes(term))) : []
  return (
    <FieldSet className='min-w-0 gap-2' aria-busy={loading}>
      <FieldLegend variant='label' className='mb-2'>{label}<RequiredMark /></FieldLegend>
      {error && <Alert variant='destructive'><AlertDescription className='flex flex-wrap items-center gap-2'>
        无法加载候选成员。<Button type='button' size='sm' variant='outline' onClick={onRetry} disabled={disabled}>重试</Button>
      </AlertDescription></Alert>}
      <div className={readOnly ? 'min-w-0 rounded-lg border' :
        'grid min-w-0 overflow-hidden rounded-lg border divide-y md:grid-cols-2 md:divide-x md:divide-y-0'}>
        <div className='flex h-96 min-w-0 flex-col md:h-[30rem]'>
          <div className='flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-muted/50 px-3'>
            <h3 className='text-sm font-medium'>已添加</h3>
            <span className='text-xs tabular-nums text-muted-foreground'>{value.length} 位</span>
          </div>
          <ScrollArea className='min-h-0 flex-1' viewportClassName='p-2 [&>div]:!block'>
            {value.length ? <ItemGroup aria-label={'已添加的' + label}>
              {value.map((id, index) => (
                <Fragment key={id}>
                  {index > 0 && <ItemSeparator />}
                  <ExpertItem expert={byId.get(id)} unavailable={!loading && !availableIds.has(id)}
                    selected disabled={readOnly || disabled} loading={loading}
                    fallbackName={fallbackNames?.[id]} onAction={() => onChange(value.filter((member) => member !== id))} />
                </Fragment>
              ))}
            </ItemGroup> : <MemberEmpty />}
          </ScrollArea>
        </div>
        {!readOnly && <div className='flex h-96 min-w-0 flex-col md:h-[30rem]'>
          <div className='flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-muted/50 px-3'>
            <h3 className='text-sm font-medium'>待添加</h3>
          </div>
          <div className='shrink-0 px-3 pt-3'>
            <InputGroup>
              <InputGroupInput id={id + '-search'} type='search' aria-label={'搜索' + label} disabled={disabled}
                maxLength={128} placeholder='搜索名称、描述或标签'
                value={search} onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) event.preventDefault()
                }} />
              <InputGroupAddon><Search aria-hidden='true' /></InputGroupAddon>
            </InputGroup>
          </div>
          <ScrollArea className='min-h-0 flex-1' viewportClassName='p-2 [&>div]:!block'>
            {loading && term ? <MemberEmpty text='正在搜索…' />
              : candidates.length ? <ItemGroup aria-label={label + '搜索结果'}>
                {candidates.map((expert, index) => (
                  <Fragment key={expert.id}>
                    {index > 0 && <ItemSeparator />}
                    <ExpertItem expert={expert} disabled={disabled || value.length >= maxMembers}
                      onAction={() => { if (!selectedIds.has(expert.id) && value.length < maxMembers) onChange([...value, expert.id]) }} />
                  </Fragment>
                ))}
              </ItemGroup> : <MemberEmpty />}
          </ScrollArea>
        </div>}
      </div>
      {unavailable.length > 0 && !loading && !readOnly && <p className='text-sm text-destructive'>请移除当前不可用的成员。</p>}
    </FieldSet>
  )
}

function MemberEmpty({ text = '暂无结果' }: { text?: string }) {
  return <Empty className='min-h-24 p-4 md:p-4' role='status'>
    <EmptyHeader><EmptyTitle className='text-sm'>{text}</EmptyTitle></EmptyHeader>
  </Empty>
}

function ExpertItem({ expert, fallbackName, selected = false, unavailable = false, disabled = false, loading = false, onAction }: {
  expert?: AgentMemberCandidate
  fallbackName?: string
  selected?: boolean
  unavailable?: boolean
  disabled?: boolean
  loading?: boolean
  onAction: () => void
}) {
  return (
    <Item role='listitem' size='sm' className='min-w-0 flex-nowrap items-start gap-2 rounded-none px-2 py-2.5'>
      <ItemMedia variant='icon' aria-hidden='true'><Bot /></ItemMedia>
      <ItemContent className='min-w-0'>
        <ItemTitle className='max-w-full flex-wrap break-words'>
          {expert?.name ?? fallbackName ?? (loading ? '正在加载成员…' : '当前不可见的成员')}
          {unavailable && <Badge variant='outline'>需移除</Badge>}
          {expert?.visibility && <ScopeBadge scope={expert.visibility === 'team' ? 'team' : 'private'} />}
        </ItemTitle>
        {expert?.description && <ItemDescription className='break-words text-xs'>{expert.description}</ItemDescription>}
        {expert && expert.tags?.length > 0 && <div className='flex flex-wrap items-center gap-1 text-xs text-muted-foreground'>
          {expert.tags.slice(0, 3).map((tag) => <Badge key={tag} variant='outline' className='max-w-full truncate'>{tag}</Badge>)}
          {expert.tags.length > 3 && <span title={expert.tags.slice(3).join('、')}>+{expert.tags.length - 3}</span>}
        </div>}
        {expert && <ResourceCreator user={expert.creator} username={expert.creator_username} />}
      </ItemContent>
      <ItemActions>
        <Button type='button' variant={selected ? 'ghost' : 'outline'} size='icon-sm' disabled={disabled}
          onClick={onAction} title={selected ? '移除' : '添加'} aria-label={(selected ? '移除 ' : '添加 ') + (expert?.name ?? fallbackName ?? '成员')}>
          {selected ? <X /> : <Plus />}
        </Button>
      </ItemActions>
    </Item>
  )
}

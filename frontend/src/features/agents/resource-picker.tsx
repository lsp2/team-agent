import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { LoadingIndicator } from '@/components/loading-indicator'
import { ScopeBadge } from '@/components/scope-badge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { skillsApi, type SkillSummary } from '@/features/skills/api'
import { SkillSourceBadge, systemSkillCreator } from '@/features/skills/skill-source-badge'
import { CapabilityCard } from './capability-card'

export type Resource = {
  id: string
  name: string
  description: string
  creator?: { display_name?: string } | null
  creator_username?: string | null
  created_at?: string
  source?: SkillSummary['source']
  is_builtin?: boolean
  visibility?: string
}
export type LibrarySource = { key: string[]; load: () => Promise<{ items: Resource[] }> }
const visibilityNames: Record<string, string> = { shared: '共享', tenant: '租户' }

export function ResourcePicker({ kind, visibility, selected, disabled, onToggle, librarySource }: {
  kind: 'skills' | 'knowledge_bases'; visibility?: string; selected: string[]; disabled: boolean
  onToggle: (id: string, checked: boolean) => void
  librarySource?: LibrarySource
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const isSkills = kind === 'skills'
  const skills = useQuery({ queryKey: ['skills', 'agent-directory'], queryFn: () => skillsApi.list('all'), enabled: isSkills })
  const libraries = useQuery({
    queryKey: librarySource?.key ?? ['agent-library-directory'], queryFn: librarySource?.load, enabled: !isSkills && !!librarySource,
  })
  const current = isSkills ? skills : libraries
  const items: Resource[] = current.data?.items ?? []
  const missing = current.isSuccess ? selected.filter((id) => !items.some((item) => item.id === id)) : []
  const term = query.trim().toLocaleLowerCase()
  const title = isSkills ? '技能' : '知识库'
  const scopeSource = isSkills && visibility ? (visibility === 'private' || visibility === 'private_template' ? 'personal' : 'team') : undefined
  const visible = items.filter((item) => {
    const matchesText = !term || [item.name, item.description, item.id, item.creator?.display_name, item.creator_username]
      .join(' ').toLocaleLowerCase().includes(term)
    const matchesScope = !scopeSource || item.is_builtin || item.source === scopeSource
    const matchesFilter = filter === 'all' || filter === item.visibility || filter === item.source
    return matchesText && matchesScope && matchesFilter
  })

  useEffect(() => {
    if (current.error) toast.error(title + '目录加载失败', { description: current.error.message })
  }, [current.error, title])

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-center gap-2'>
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={'搜索' + title}
          aria-label={'搜索' + title} className='min-w-32 flex-1' />
        {!isSkills && <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger aria-label={'筛选' + title}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部可见性</SelectItem>
            {(visibility === 'private' || visibility === 'private_template') && <SelectItem value='private'>个人</SelectItem>}
            <SelectItem value='tenant'>租户</SelectItem>
            <SelectItem value='shared'>共享</SelectItem>
          </SelectContent>
        </Select>}
        <span className='text-xs text-muted-foreground'>已选 {isSkills ? selected.length : selected.length - missing.length}</span>
      </div>

      {current.isPending && <LoadingIndicator compact label={'正在加载' + title} />}
      {current.isError && <Button type='button' variant='outline' size='sm' onClick={() => void current.refetch()}>重新加载</Button>}
      {current.isSuccess && (visible.length ? (
        <div className='grid min-w-0 gap-3 sm:grid-cols-2'>
          {visible.map((item) => (
            <CapabilityCard key={item.id} title={item.name} description={item.description}
              creator={isSkills ? item.is_builtin ? systemSkillCreator : item.creator?.display_name ?? item.creator_username ?? null : item.creator_username ?? null}
              createdAt={isSkills ? item.created_at : undefined}
              checked={selected.includes(item.id)}
              disabled={disabled} onCheckedChange={(checked) => onToggle(item.id, checked)}>
              <div className='flex flex-wrap gap-1.5'>
                {isSkills && <SkillSourceBadge isBuiltin={item.is_builtin} source={item.source} />}
                {item.visibility && (item.visibility === 'private' || item.visibility === 'team' ? <ScopeBadge scope={item.visibility} /> :
                  <Badge variant='outline'>{visibilityNames[item.visibility] ?? item.visibility}</Badge>)}
              </div>
              <code className='mt-2 block break-all text-xs text-muted-foreground'>{item.id}</code>
            </CapabilityCard>
          ))}
        </div>
      ) : <p className='rounded-md border border-dashed p-4 text-sm text-muted-foreground'>
        {items.length ? '没有匹配的资源' : '目录中暂无资源'}
      </p>)}

      {isSkills && missing.map((id) => (
        <div key={id} className='flex items-center justify-between gap-2 rounded-md border border-dashed p-2 text-sm'>
          <span className='min-w-0'><Badge variant='outline'>旧 / 不可见</Badge> <code className='break-all'>{id}</code></span>
          <Button type='button' size='sm' variant='ghost' disabled={disabled} onClick={() => onToggle(id, false)}>移除</Button>
        </div>
      ))}
    </div>
  )
}

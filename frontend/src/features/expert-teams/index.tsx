import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { agentApi, type AgentSummary } from '@/features/agents/api'
import { platformRequest } from '@/features/platform/api'

type TeamInput = {
  name: string
  description: string
  category: string
  badge: string
  tags: string[]
  visibility: 'private' | 'tenant' | 'platform_template'
  concurrency: number
  auto_dispatch: boolean
  members: string[]
}
type Team = TeamInput & { id: string; version: number; can_edit: boolean }
const path = '/expert-teams'
const visibilityLabels = { private: '私有', tenant: '租户可见', platform_template: '平台模板' }
const blank: TeamInput = {
  name: '', description: '', category: '', badge: '', tags: [], visibility: 'private',
  concurrency: 1, auto_dispatch: false, members: [],
}
const field = 'flex min-w-0 flex-col gap-1.5 text-sm font-medium'
const control = 'rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-ring'

export function ExpertTeamsPage({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const client = useQueryClient()
  const key = ['expert-teams', scope]
  const teams = useQuery({ queryKey: key, queryFn: () => platformRequest<{items: Team[]}>(path) })
  const agents = useQuery({ queryKey: ['agents', scope], queryFn: agentApi.list })
  const [selected, setSelected] = useState<Team | 'create' | null>(null)
  const [remove, setRemove] = useState<Team | null>(null)
  const mutation = useMutation({
    mutationFn: ({ team, input }: { team?: Team; input?: TeamInput }) => {
      if (team && !input) return platformRequest<undefined>(path + '/' + team.id + '?version=' + team.version, 'DELETE')
      if (team) return platformRequest<Team>(path + '/' + team.id, 'PUT', { ...input, version: team.version })
      return platformRequest<Team>(path, 'POST', input)
    },
    onSuccess: () => {
      setSelected(null)
      setRemove(null)
      void client.invalidateQueries({ queryKey: key })
    },
  })
  function close() {
    if (mutation.isPending) return
    setSelected(null)
    setRemove(null)
    mutation.reset()
  }
  const experts = (agents.data?.items ?? []).filter((agent) => agent.status === 'published' && agent.visibility !== 'template')
  return (
    <section className='flex flex-col gap-4'>
      <div className='flex items-center justify-between gap-3'>
        <h2 className='font-semibold'>专家团</h2>
        {canWrite && <Button onClick={() => setSelected('create')}>新建专家团</Button>}
      </div>
      {teams.isPending && <p role='status'>正在加载专家团…</p>}
      {teams.isError && <Alert variant='destructive'><AlertDescription>
        {teams.error.message} <Button variant='outline' onClick={() => void teams.refetch()}>重新加载</Button>
      </AlertDescription></Alert>}
      {teams.isSuccess && (teams.data.items.length ? (
        <ul className='divide-y rounded-xl border bg-card'>
          {teams.data.items.map((team) => (
            <li key={team.id} className='flex flex-wrap items-center gap-2 px-4 py-3'>
              <Button variant='link' className='px-0' onClick={() => setSelected(team)}>{team.name}</Button>
              {team.badge && <Badge>{team.badge}</Badge>}
              <Badge variant='outline'>{visibilityLabels[team.visibility]}</Badge>
              <span className='text-sm text-muted-foreground'>{team.members.length} 位成员</span>
              {team.category && <span className='text-sm text-muted-foreground'>{team.category}</span>}
              {canWrite && team.can_edit && <Button variant='ghost' size='sm' className='ms-auto' onClick={() => setRemove(team)}>删除</Button>}
            </li>
          ))}
        </ul>
      ) : <p className='rounded-xl border border-dashed p-6 text-sm text-muted-foreground'>暂无专家团</p>)}
      {selected && (
        <Dialog open onOpenChange={(open) => { if (!open) close() }}>
          <DialogContent className='max-h-[88vh] overflow-y-auto sm:max-w-2xl' showCloseButton={!mutation.isPending}>
            <DialogTitle>{selected === 'create' ? '新建专家团' : selected.name}</DialogTitle>
            <DialogDescription>配置已发布的专家成员及协作方式。</DialogDescription>
            <TeamForm team={selected === 'create' ? undefined : selected} experts={experts}
              loadingExperts={agents.isPending} expertsError={agents.error}
              readOnly={!canWrite || (selected !== 'create' && !selected.can_edit)}
              busy={mutation.isPending} error={mutation.error} onClose={close}
              onSave={(input) => mutation.mutate({ team: selected === 'create' ? undefined : selected, input })} />
          </DialogContent>
        </Dialog>
      )}
      {remove && (
        <Dialog open onOpenChange={(open) => { if (!open) close() }}>
          <DialogContent showCloseButton={!mutation.isPending}>
            <DialogTitle>删除专家团</DialogTitle>
            <DialogDescription>确认删除「{remove.name}」？</DialogDescription>
            {mutation.error && <Alert variant='destructive'><AlertDescription>{mutation.error.message}</AlertDescription></Alert>}
            <DialogFooter>
              <Button variant='outline' disabled={mutation.isPending} onClick={close}>取消</Button>
              <Button variant='destructive' disabled={mutation.isPending} onClick={() => mutation.mutate({ team: remove })}>删除</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}

function TeamForm({ team, experts, loadingExperts, expertsError, readOnly, busy, error, onSave, onClose }: {
  team?: Team
  experts: AgentSummary[]
  loadingExperts: boolean
  expertsError: Error | null
  readOnly: boolean
  busy: boolean
  error: Error | null
  onSave: (input: TeamInput) => void
  onClose: () => void
}) {
  const [input, setInput] = useState<TeamInput>(() => team ? {
    name: team.name, description: team.description, category: team.category, badge: team.badge,
    tags: team.tags, visibility: team.visibility, concurrency: team.concurrency,
    auto_dispatch: team.auto_dispatch, members: team.members,
  } : blank)
  const [tags, setTags] = useState(input.tags.join('，'))
  const expertNames = new Map(experts.map((agent) => [agent.id, agent.name]))
  const eligible = experts.filter((agent) => input.visibility === 'private' || agent.visibility === 'team')
  const unavailable = input.members.filter((id) => !eligible.some((agent) => agent.id === id))

  function update<K extends keyof TeamInput>(key: K, value: TeamInput[K]) {
    setInput((current) => ({ ...current, [key]: value }))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    onSave({ ...input, tags: [...new Set(tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean))] })
  }

  return (
    <form className='flex flex-col gap-4' onSubmit={submit}>
      <fieldset disabled={busy || readOnly} className='grid min-w-0 gap-4 sm:grid-cols-2'>
        <label className={field}>名称<Input required maxLength={128} value={input.name} onChange={(event) => update('name', event.target.value)} /></label>
        <label className={field}>分类<Input maxLength={128} value={input.category} onChange={(event) => update('category', event.target.value)} /></label>
        <label className={field + ' sm:col-span-2'}>描述<textarea rows={3} className={control} maxLength={4096} value={input.description} onChange={(event) => update('description', event.target.value)} /></label>
        <label className={field}>徽标文字<Input maxLength={48} value={input.badge} onChange={(event) => update('badge', event.target.value)} /></label>
        <label className={field}>标签<Input value={tags} placeholder='用逗号分隔' onChange={(event) => setTags(event.target.value)} /></label>
        <label className={field}>可见性
          <select className={control} value={input.visibility} onChange={(event) => update('visibility', event.target.value as TeamInput['visibility'])}>
            {Object.entries(visibilityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className={field}>最大并发成员数<Input type='number' required min={1} max={100} value={input.concurrency || ''} onChange={(event) => update('concurrency', Number(event.target.value))} /></label>
        <label className='flex items-center gap-2 text-sm sm:col-span-2'>
          <input type='checkbox' checked={input.auto_dispatch} onChange={(event) => update('auto_dispatch', event.target.checked)} />自动调度协作
        </label>
        <fieldset className='min-w-0 rounded-lg border px-3 pb-3 sm:col-span-2' aria-busy={loadingExperts}>
          <legend className='px-1 text-sm font-medium'>成员专家</legend>
          {loadingExperts && <p className='text-sm text-muted-foreground'>正在加载专家…</p>}
          {expertsError && <p className='text-sm text-destructive'>{expertsError.message}</p>}
          {!eligible.length && !loadingExperts && !expertsError && <p className='text-sm text-muted-foreground'>暂无符合可见性要求的已发布专家。</p>}
          <div className='grid max-h-40 gap-2 overflow-y-auto sm:grid-cols-2'>
            {[...eligible.map((agent) => agent.id), ...unavailable].map((id) => (
              <label key={id} className='flex items-center gap-2 text-sm'>
                <input type='checkbox' checked={input.members.includes(id)} onChange={(event) => update('members', event.target.checked ? [...input.members, id] : input.members.filter((member) => member !== id))} />
                {expertNames.get(id) ?? '当前不可见的专家'}
              </label>
            ))}
          </div>
          {unavailable.length > 0 && !loadingExperts && !readOnly && <p className='mt-2 text-sm text-destructive'>请取消选择不符合可见性要求的专家。</p>}
        </fieldset>
      </fieldset>
      {error && <Alert variant='destructive'><AlertDescription>{error.message}</AlertDescription></Alert>}
      <DialogFooter>
        <Button type='button' variant='outline' disabled={busy} onClick={onClose}>{readOnly ? '关闭' : '取消'}</Button>
        {!readOnly && <Button disabled={busy || unavailable.length > 0 || loadingExperts}>{busy ? '保存中…' : '保存'}</Button>}
      </DialogFooter>
    </form>
  )
}

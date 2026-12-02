import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Check, RefreshCw } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { agentApi, type AgentSummary } from '@/features/agents/api'
import { platformRequest } from '@/features/platform/api'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ScrollArea } from '@/components/ui/scroll-area'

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
  const formId = useId()
  const [remove, setRemove] = useState<Team | null>(null)
  const mutation = useMutation({
    mutationFn: ({ team, input }: { team?: Team; input?: TeamInput }) => {
      if (team && !input) return platformRequest<undefined>(path + '/' + team.id + '?version=' + team.version, 'DELETE')
      if (team) return platformRequest<Team>(path + '/' + team.id, 'PUT', { ...input, version: team.version })
      return platformRequest<Team>(path, 'POST', input)
    },
    onSuccess: (_result, variables) => {
      setSelected(null)
      setRemove(null)
      void client.invalidateQueries({ queryKey: key })
      toast.success(variables.team && !variables.input ? '已删除专家团' : variables.team ? '已保存专家团' : '已新建专家团')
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
    <section className='flex min-w-0 flex-col gap-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div>
          <h2 className='text-lg font-semibold'>专家团目录</h2>
          <p className='text-sm text-muted-foreground'>将已发布的专家组合起来，配置可见范围和协作方式。</p>
        </div>
        <div className='flex items-center gap-2'>
          <Button variant='outline' size='sm' disabled={teams.isFetching} onClick={() => void teams.refetch()}>
            <RefreshCw className={teams.isFetching ? 'animate-spin' : undefined} />
            {teams.isFetching ? '刷新中' : '刷新'}
          </Button>
          {canWrite && <Button onClick={() => setSelected('create')}>新建专家团</Button>}
        </div>
      </div>
      {teams.isPending && <p role='status'>正在加载专家团…</p>}
      {teams.isError && <Alert variant='destructive'><AlertDescription>
        {teams.error.message} <Button variant='outline' onClick={() => void teams.refetch()}>重新加载</Button>
      </AlertDescription></Alert>}
      {teams.isSuccess && (teams.data.items.length ? (
        <Table aria-label='专家团列表'>
          <TableHeader><TableRow>
            <TableHead>名称</TableHead><TableHead>分类</TableHead><TableHead>可见性</TableHead>
            <TableHead>标签</TableHead><TableHead>成员专家</TableHead><TableHead>协作配置</TableHead><TableHead className='text-right'>操作</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {teams.data.items.map((team) => (
              <TableRow key={team.id}>
                <TableCell>
                  <div className='font-medium'>{team.name}</div>
                  {team.description && <div className='mt-1 max-w-sm truncate text-xs text-muted-foreground'>{team.description}</div>}
                </TableCell>
                <TableCell>{team.category || <span className='text-muted-foreground'>未分类</span>}</TableCell>
                <TableCell><Badge variant='outline'>{visibilityLabels[team.visibility]}</Badge></TableCell>
                <TableCell>{team.tags.length ? <div className='flex flex-wrap gap-1'>{team.tags.map((tag) => <Badge key={tag} variant='secondary'>{tag}</Badge>)}</div> : <span className='text-muted-foreground'>—</span>}</TableCell>
                <TableCell>{team.members.length} 位专家</TableCell>
                <TableCell className='text-sm text-muted-foreground'>
                  并发 {team.concurrency} · {team.auto_dispatch ? '自动调度' : '手动调度'}
                  {team.badge && <Badge className='ms-2'>{team.badge}</Badge>}
                </TableCell>
                <TableCell className='text-right'>
                  <div className='flex justify-end gap-1'>
                    <Button variant='ghost' size='sm' aria-label={(team.can_edit && canWrite ? '编辑' : '查看') + '专家团 ' + team.name}
                      onClick={() => setSelected(team)}>{team.can_edit && canWrite ? '编辑' : '查看'}</Button>
                    {canWrite && team.can_edit && <Button variant='ghost' size='sm' aria-label={'删除专家团 ' + team.name}
                      onClick={() => setRemove(team)}>删除</Button>}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : <p className='rounded-xl border border-dashed bg-muted/30 p-6 text-sm text-muted-foreground'>当前租户还没有专家团。新建后可在此管理成员与协作配置。</p>)}
      {selected && (
        <Sheet open onOpenChange={(open) => { if (!open) close() }}>
          <SheetContent side='right' className='w-full gap-0 overflow-hidden sm:max-w-2xl' showCloseButton={!mutation.isPending}>
            <SheetHeader className='shrink-0 border-b pe-12'>
              <SheetTitle>{selected === 'create' ? '新建专家团' : selected.can_edit && canWrite ? '编辑专家团' : '查看专家团'}</SheetTitle>
              <SheetDescription>配置已发布的专家成员及协作方式。</SheetDescription>
            </SheetHeader>
            <TeamForm key={selected === 'create' ? 'create' : selected.id} team={selected === 'create' ? undefined : selected} experts={experts}
              loadingExperts={agents.isPending} expertsError={agents.error} retryExperts={() => void agents.refetch()}
              readOnly={!canWrite || (selected !== 'create' && !selected.can_edit)}
              busy={mutation.isPending} error={mutation.error} onClose={close} formId={formId}
              onSave={(input) => mutation.mutate({ team: selected === 'create' ? undefined : selected, input })} />
          </SheetContent>
        </Sheet>
      )}
      {remove && (
        <Dialog open onOpenChange={(open) => { if (!open) close() }}>
          <DialogContent showCloseButton={!mutation.isPending}>
            <DialogHeader>
              <DialogTitle>删除专家团</DialogTitle>
              <DialogDescription>删除「{remove.name}」后将解除专家团配置，但不会删除其中的智能体。确认删除？</DialogDescription>
            </DialogHeader>
            {mutation.error && <Alert variant='destructive'><AlertDescription>{mutation.error.message}</AlertDescription></Alert>}
            <DialogFooter>
              <Button variant='outline' autoFocus disabled={mutation.isPending} onClick={close}>取消</Button>
              <Button variant='destructive' disabled={mutation.isPending} onClick={() => mutation.mutate({ team: remove })}>删除专家团</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}

function TeamForm({ team, experts, loadingExperts, expertsError, retryExperts, readOnly, busy, error, onSave, onClose, formId }: {
  team?: Team
  experts: AgentSummary[]
  loadingExperts: boolean
  expertsError: Error | null
  retryExperts: () => void
  readOnly: boolean
  busy: boolean
  error: Error | null
  onSave: (input: TeamInput) => void
  onClose: () => void
  formId: string
}) {
  const [input, setInput] = useState<TeamInput>(() => team ? {
    name: team.name, description: team.description, category: team.category, badge: team.badge,
    tags: team.tags, visibility: team.visibility, concurrency: team.concurrency,
    auto_dispatch: team.auto_dispatch, members: team.members,
  } : blank)
  const [tags, setTags] = useState(input.tags.join('，'))
  const expertsById = new Map(experts.map((agent) => [agent.id, agent]))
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
    <>
    <ScrollArea className='min-h-0 flex-1 px-4 py-4 pr-5'>
    <form id={formId} className='flex flex-col gap-4' onSubmit={submit}>
      <fieldset disabled={busy || readOnly} className='grid min-w-0 gap-4 sm:grid-cols-2'>
        <label className={field}>名称<Input required maxLength={128} value={input.name} onChange={(event) => update('name', event.target.value)} /></label>
        <label className={field}>分类<Input maxLength={128} value={input.category} onChange={(event) => update('category', event.target.value)} /></label>
        <label className={field + ' sm:col-span-2'}>描述<textarea rows={3} className={control} maxLength={4096} value={input.description} onChange={(event) => update('description', event.target.value)} /></label>
        <label className={field}>徽标文字<Input maxLength={48} value={input.badge} onChange={(event) => update('badge', event.target.value)} /></label>
        <label className={field}>标签<Input value={tags} placeholder='用逗号分隔' onChange={(event) => setTags(event.target.value)} /></label>
        <label className={field}>可见性
          <Select disabled={readOnly || busy} value={input.visibility} onValueChange={(value) => update('visibility', value as TeamInput['visibility'])}><SelectTrigger className={control}><SelectValue/></SelectTrigger><SelectContent>
            {Object.entries(visibilityLabels).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent></Select>
        </label>
        <label className={field}>最大并发成员数<Input type='number' required min={1} max={100} value={input.concurrency || ''} onChange={(event) => update('concurrency', Number(event.target.value))} /></label>
        <label className='flex items-center gap-2 text-sm sm:col-span-2'>
          <Switch checked={input.auto_dispatch} disabled={readOnly || busy} onCheckedChange={(checked) => update('auto_dispatch', checked)} />自动调度协作
        </label>
        <fieldset className='min-w-0 rounded-lg border px-3 pb-3 sm:col-span-2' aria-busy={loadingExperts}>
          <legend className='px-1 text-sm font-medium'>成员专家</legend>
          {loadingExperts && <p className='text-sm text-muted-foreground'>正在加载专家…</p>}
          {expertsError && <div className='flex flex-wrap items-center gap-2 text-sm text-destructive' role='alert'><span>{expertsError.message}</span><Button type='button' size='sm' variant='outline' onClick={retryExperts}>重新加载专家</Button></div>}
          {!eligible.length && !loadingExperts && !expertsError && <p className='text-sm text-muted-foreground'>暂无符合可见性要求的已发布专家。</p>}
          <ItemGroup aria-label='成员专家候选' className='gap-2'>
            {[...eligible.map((agent) => agent.id), ...unavailable].map((id) => {
              const expert = expertsById.get(id)
              const checked = input.members.includes(id)
              const ineligible = unavailable.includes(id)
              return (
                <div key={id} role='listitem'>
                  <Item asChild size='sm' variant='outline' className='w-full flex-nowrap gap-2 px-2 py-2 text-left hover:bg-accent/50 data-[selected=true]:border-primary data-[selected=true]:bg-accent disabled:cursor-default disabled:hover:bg-transparent'>
                    <button type='button' aria-pressed={checked} data-selected={checked} disabled={readOnly || busy}
                      onClick={() => update('members', checked ? input.members.filter((member) => member !== id) : [...input.members, id])}>
                      <ItemMedia variant='icon' aria-hidden='true'><Bot className='size-4' /></ItemMedia>
                      <ItemContent className='min-w-0'>
                        <ItemTitle className='max-w-full flex-wrap break-words'>
                          {expert?.name ?? '当前不可见的专家'}
                          {ineligible && <Badge variant='outline'>需移除</Badge>}
                          {expert && <Badge variant='secondary'>{expert.visibility === 'private' ? '私有' : '团队'}</Badge>}
                        </ItemTitle>
                        {expert?.description && <ItemDescription className='break-words text-xs'>{expert.description}</ItemDescription>}
                        {expert && <div className='flex flex-wrap items-center gap-1 text-xs text-muted-foreground'>
                          <span>{expert.runtime === 'agent' ? '智能体运行时' : '用户运行时'}</span>
                          {expert.tags.slice(0, 3).map((tag) => <Badge key={tag} variant='outline' className='max-w-full truncate'>{tag}</Badge>)}
                          {expert.tags.length > 3 && <span title={expert.tags.slice(3).join('、')}>+{expert.tags.length - 3}</span>}
                        </div>}
                      </ItemContent>
                      <ItemActions className='w-4 shrink-0'>
                        {checked && <Check className='size-4 text-primary' aria-hidden='true' />}
                      </ItemActions>
                    </button>
                  </Item>
                </div>
              )
            })}
          </ItemGroup>
          {unavailable.length > 0 && !loadingExperts && !readOnly && <p className='mt-2 text-sm text-destructive'>请取消选择不符合可见性要求的专家。</p>}
        </fieldset>
      </fieldset>
      {error && <Alert variant='destructive'><AlertDescription>{error.message}</AlertDescription></Alert>}
    </form>
    </ScrollArea>
    <SheetFooter className='shrink-0 flex-row flex-wrap justify-end border-t'>
      <Button type='button' variant='outline' disabled={busy} onClick={onClose}>{readOnly ? '关闭' : '取消'}</Button>
      {!readOnly && <Button type='submit' form={formId} disabled={busy || unavailable.length > 0 || loadingExperts || input.members.length === 0}>{busy ? '保存中…' : '保存'}</Button>}
    </SheetFooter>
    </>
  )
}

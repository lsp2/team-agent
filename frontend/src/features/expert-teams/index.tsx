import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { WithdrawApprovalConfirmation } from '@/features/approvals/withdraw-confirmation'
import { UserDisplay, type UserIdentity } from '@/components/user-display'
import { ResourceCreator } from '@/components/username-avatar'
import { publicationFilterOptions } from '@/features/agents/list-filters'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { TableRowActions } from '@/components/table-row-actions'
import { TableEmptyState } from '@/components/table-empty-state'
import { StatusBadge } from '@/components/status-badge'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Check, Plus } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { ScopeBadge } from '@/components/scope-badge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { agentApi, isTemplate, publicationLabels, publicationTones, type AgentSummary } from '@/features/agents/api'
import { platformRequest } from '@/features/platform/api'
import { ScrollArea } from '@/components/ui/scroll-area'

type TeamInput = {
  name: string
  description: string
  category: string
  badge: string
  tags: string[]
  visibility: 'private' | 'tenant'
  concurrency: number
  auto_dispatch: boolean
  members: string[]
  status: 'published'
}
type Team = Omit<TeamInput, 'status'> & {
  id: string; creator?: UserIdentity | null; creator_username?: string | null; version: number; status: keyof typeof publicationLabels
  can_edit: boolean; can_delete: boolean; can_share: boolean; can_create_team: boolean
  delete_mode: 'direct' | 'approval' | null
  pending_action: 'publish' | 'delete' | null
  withdraw_approval_id: string | null
}
const path = '/expert-teams'
const visibilityLabels = { private: '个人', tenant: '团队' }
const blank: TeamInput = {
  name: '', description: '', category: '', badge: '', tags: [], visibility: 'private', status: 'published',
  concurrency: 1, auto_dispatch: false, members: [],
}
const field = 'flex min-w-0 flex-col gap-1.5 text-sm font-medium'

export function ExpertTeamsPage({ scope, canWrite }: {
  scope: string; canWrite: boolean
}) {
  const client = useQueryClient()
  const key = ['expert-teams', scope]
  const agents = useQuery({ queryKey: ['agents', scope], queryFn: agentApi.list })
  const [visibility, setVisibility] = useState('all')
  const [status, setStatus] = useState('all')
  const [category, setCategory] = useState('all')
  const [dispatch, setDispatch] = useState('all')
  const paging = useServerTablePage([visibility, status, category, dispatch].join(':'))
  const params = new URLSearchParams({ offset: String(paging.offset), limit: String(paging.pageSize) })
  if (visibility !== 'all') params.set('source', visibility)
  if (status !== 'all') params.set('status', status)
  if (category !== 'all') params.set('category', category.slice('category:'.length))
  if (dispatch !== 'all') params.set('dispatch', dispatch)
  const teams = useQuery({ queryKey: [...key, params.toString()],
    queryFn: () => platformRequest<{ items: Team[]; total: number; categories: string[] }>(path + '?' + params) })
  const categories = Object.fromEntries((teams.data?.categories ?? []).map(name => ['category:' + name, name]))
  const rows = teams.data?.items ?? []
  const [selected, setSelected] = useState<Team | 'create' | null>(null)
  const formId = useId()
  const [teamCreation, setTeamCreation] = useState<'personal' | 'request' | 'direct'>('personal')
  const sharing = teamCreation !== 'personal'
  const direct = teamCreation === 'direct'
  const [confirming, setConfirming] = useState<Team>()
  function changed() {
    void client.invalidateQueries({ queryKey: key })
    void client.invalidateQueries({ queryKey: ['approvals', scope] })
  }
  async function remove(team: Team) {
    if (!team.delete_mode) throw new Error('此记录的删除权限已变更，请刷新列表')
    const params = new URLSearchParams({ version: String(team.version), expected_mode: team.delete_mode })
    await platformRequest(path + '/' + team.id + '?' + params, 'DELETE')
    changed()
    toast.success(team.delete_mode === 'approval' ? '已提交审核申请' : '已删除专家团')
  }
  const mutation = useMutation({
    mutationFn: ({ team, input }: { team?: Team; input: TeamInput }) => {
      if (team && sharing) return platformRequest<Team>(path + '/' + team.id + '/share', 'POST', { ...input, version: team.version, direct })
      if (team) return platformRequest<Team>(path + '/' + team.id, 'PUT', { ...input, version: team.version })
      return platformRequest<Team>(path, 'POST', input)
    },
    onSuccess: (result) => {
      setSelected(null)
      setTeamCreation('personal')
      changed()
      toast.success(result.status === 'pending' ? '已提交审核申请' : '已保存专家团')
    },
  })
  function close() {
    if (mutation.isPending) return
    setSelected(null)
    setTeamCreation('personal')
    mutation.reset()
  }
  const experts = (agents.data?.items ?? []).filter((agent) => agent.status === 'published' && !isTemplate(agent.visibility) && !agent.pending_action)
  return (
    <section className='flex min-w-0 flex-col gap-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <TableFilter label='专家团可见性' allLabel='全部可见性' options={visibilityLabels} value={visibility} onChange={setVisibility} />
        <TableFilter label='专家团状态' allLabel='全部状态' options={publicationFilterOptions} value={status} onChange={setStatus} />
        <TableFilter label='专家团分类' allLabel='全部分类' options={{ ...categories, 'category:': '未分类' }} value={category} onChange={setCategory} />
        <TableFilter label='专家团调度方式' allLabel='全部调度方式' options={{ auto: '自动调度', manual: '手动调度' }} value={dispatch} onChange={setDispatch} />
        <TableRefresh busy={teams.isFetching} refresh={() => void teams.refetch()} />
        {canWrite && (
          <Button size='sm' className='ms-auto' onClick={() => setSelected('create')}>
            <Plus aria-hidden='true' />新建专家团
          </Button>
        )}
      </div>
      {teams.isPending && <p role='status'>正在加载专家团…</p>}
      {teams.isError && <Alert variant='destructive'><AlertDescription>
        {teams.error.message} <Button variant='outline' onClick={() => void teams.refetch()}>重新加载</Button>
      </AlertDescription></Alert>}
      {teams.isSuccess && (rows.length ? (
        <Table aria-label='专家团列表'>
          <TableHeader><TableRow>
            <TableHead>名称</TableHead><TableHead>创建者</TableHead><TableHead>分类</TableHead><TableHead>可见性</TableHead><TableHead>状态</TableHead>
            <TableHead>标签</TableHead><TableHead>成员专家</TableHead><TableHead>协作配置</TableHead><TableHead className='text-right'>操作</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((team) => (
              <TableRow key={team.id}>
                <TableCell>
                  <div className='font-medium'>{team.name}</div>
                  {team.description && <div className='mt-1 max-w-sm truncate text-xs text-muted-foreground'>{team.description}</div>}
                </TableCell>
                <TableCell><UserDisplay user={team.creator} fallbackUsername={team.creator_username} /></TableCell>
                <TableCell>{team.category || <span className='text-muted-foreground'>未分类</span>}</TableCell>
                <TableCell><ScopeBadge scope={team.visibility === 'tenant' ? 'team' : 'private'} /></TableCell>
                <TableCell>{team.pending_action === 'delete'
                  ? <StatusBadge tone='warning'>待审核删除</StatusBadge>
                  : <StatusBadge tone={publicationTones[team.status]}>{publicationLabels[team.status]}</StatusBadge>}</TableCell>
                <TableCell>{team.tags.length ? <div className='flex flex-wrap gap-1'>{team.tags.map((tag) => <Badge key={tag} variant='outline'>{tag}</Badge>)}</div> : <span className='text-muted-foreground'>—</span>}</TableCell>
                <TableCell>{team.members.length} 位专家</TableCell>
                <TableCell className='text-sm text-muted-foreground'>
                  并发 {team.concurrency} · {team.auto_dispatch ? '自动调度' : '手动调度'}
                  {team.badge && <Badge variant='outline' className='ms-2'>{team.badge}</Badge>}
                </TableCell>
                <TableCell className='text-right'>
                  <TableRowActions name={team.name} configure={() => setSelected(team)}
                    actions={[
                      ...(team.can_create_team || team.can_share ? [{
                        label: '发布团队版',
                        run: () => { setTeamCreation(team.can_create_team ? 'direct' : 'request'); setSelected(team) },
                      }] : []),
                    ]}
                    locked={team.pending_action !== null || team.status === 'pending'}
                    remove={(team.withdraw_approval_id || team.can_delete) ? () => setConfirming(team) : undefined} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : <TableEmptyState />)}
      {selected && (
        <Sheet open onOpenChange={(open) => { if (!open) close() }}>
          <SheetContent side='right' className='w-full gap-0 overflow-hidden sm:max-w-2xl' showCloseButton={!mutation.isPending}>
            <SheetHeader className='shrink-0 border-b pe-12'>
              <SheetTitle>{sharing ? '发布团队专家团' : selected === 'create' ? '新建专家团' : selected.can_edit && canWrite ? '编辑专家团' : '查看专家团'}</SheetTitle>
              <SheetDescription>{sharing ? '为团队副本配置专家成员及协作方式。' : '配置已发布的专家成员及协作方式。'}</SheetDescription>
            </SheetHeader>
            <TeamForm key={selected === 'create' ? 'create' : selected.id} team={selected === 'create' ? undefined : selected} experts={experts}
              loadingExperts={agents.isPending} expertsError={agents.error} retryExperts={() => void agents.refetch()}
              readOnly={!canWrite || (selected !== 'create' && !selected.can_edit)} sharing={sharing}
              busy={mutation.isPending} error={mutation.error} onClose={close} formId={formId}
              onSave={(input) => mutation.mutate({ team: selected === 'create' ? undefined : selected, input })} />
          </SheetContent>
        </Sheet>
      )}
      {confirming?.withdraw_approval_id && <WithdrawApprovalConfirmation id={confirming.withdraw_approval_id}
        name={confirming.name} scope={scope} publication={confirming.pending_action === 'publish'} close={() => setConfirming(undefined)} />}
      <TablePagination {...paging} pageCount={tablePageCount(teams.data?.total, paging.pageSize)} pending={teams.isFetching} />
      {confirming && !confirming.withdraw_approval_id && <DeleteConfirmation title='删除专家团' name={confirming.name}
        consequence={confirming.delete_mode === 'approval'
          ? '管理员通过审核后删除此团队版。' : '成员智能体将保留。'}
        close={() => setConfirming(undefined)} remove={() => remove(confirming)} />}
    </section>
  )
}

function TeamForm({ team, experts, loadingExperts, expertsError, retryExperts, readOnly, sharing, busy, error, onSave, onClose, formId }: {
  team?: Team
  experts: AgentSummary[]
  loadingExperts: boolean
  expertsError: Error | null
  retryExperts: () => void
  readOnly: boolean
  sharing: boolean
  busy: boolean
  error: Error | null
  onSave: (input: TeamInput) => void
  onClose: () => void
  formId: string
}) {
  const [input, setInput] = useState<TeamInput>(() => team ? {
    name: team.name, description: team.description, category: team.category, badge: team.badge,
    tags: team.tags, visibility: sharing ? 'tenant' : team.visibility, concurrency: team.concurrency,
    status: 'published',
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
    <ScrollArea className='min-h-0 flex-1 px-4 py-4 pr-5' viewportClassName='p-1.5'>
    <form id={formId} className='flex flex-col gap-4' onSubmit={submit}>
      <fieldset disabled={busy || readOnly} className='grid min-w-0 gap-4 sm:grid-cols-2'>
        <label className={field}>名称<Input required maxLength={128} value={input.name} onChange={(event) => update('name', event.target.value)} /></label>
        <label className={field}>分类<Input maxLength={128} value={input.category} onChange={(event) => update('category', event.target.value)} /></label>
        <label className={field + ' sm:col-span-2'}>描述<Textarea rows={3} maxLength={4096} value={input.description} onChange={(event) => update('description', event.target.value)} /></label>
        <label className={field}>徽标文字<Input maxLength={48} value={input.badge} onChange={(event) => update('badge', event.target.value)} /></label>
        <label className={field}>标签<Input value={tags} placeholder='用逗号分隔' onChange={(event) => setTags(event.target.value)} /></label>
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
                          {expert && <ScopeBadge scope={expert.visibility === 'team' ? 'team' : 'private'} />}
                        </ItemTitle>
                        {expert?.description && <ItemDescription className='break-words text-xs'>{expert.description}</ItemDescription>}
                        {expert && expert.tags.length > 0 && <div className='flex flex-wrap items-center gap-1 text-xs text-muted-foreground'>
                          {expert.tags.slice(0, 3).map((tag) => <Badge key={tag} variant='outline' className='max-w-full truncate'>{tag}</Badge>)}
                          {expert.tags.length > 3 && <span title={expert.tags.slice(3).join('、')}>+{expert.tags.length - 3}</span>}
                        </div>}
                        {expert && <>
                          <span className='sr-only'>创建者</span>
                          <ResourceCreator user={expert.creator} username={expert.creator_username} />
                        </>}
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
      {!readOnly && <Button type='submit' form={formId} disabled={busy || unavailable.length > 0 || loadingExperts || input.members.length === 0}>{busy ? '正在保存…' : sharing ? '发布团队版' : team?.status === 'draft' ? '发布个人版' : '保存'}</Button>}
    </SheetFooter>
    </>
  )
}

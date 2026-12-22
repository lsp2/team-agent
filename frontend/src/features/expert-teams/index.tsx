import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { WithdrawApprovalConfirmation } from '@/features/approvals/withdraw-confirmation'
import { UserDisplay, type UserIdentity } from '@/components/user-display'
import { publicationFilterOptions } from '@/features/agents/list-filters'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { TableRowActions } from '@/components/table-row-actions'
import { TableEmptyState } from '@/components/table-empty-state'
import { StatusBadge } from '@/components/status-badge'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { ScopeBadge } from '@/components/scope-badge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { NumberInput } from '@/components/ui/number-input'
import { Field, FieldLabel } from '@/components/ui/field'
import { RequiredMark } from '@/components/required-mark'
import { AgentTagPicker } from '@/features/agents/tag-picker'
import { AgentMemberPicker } from '@/features/agents/member-picker'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { agentApi, isTemplate, publicationLabels, publicationTones, type AgentSummary } from '@/features/agents/api'
import { platformRequest } from '@/features/platform/api'
import { ScrollArea } from '@/components/ui/scroll-area'

type TeamInput = {
  name: string
  description: string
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
  name: '', description: '', tags: [], visibility: 'private', status: 'published',
  concurrency: 1, auto_dispatch: false, members: [],
}

export function ExpertTeamsPage({ scope, canWrite }: {
  scope: string; canWrite: boolean
}) {
  const client = useQueryClient()
  const key = ['expert-teams', scope]
  const [visibility, setVisibility] = useState('all')
  const [status, setStatus] = useState('all')
  const [dispatch, setDispatch] = useState('all')
  const paging = useServerTablePage([visibility, status, dispatch].join(':'))
  const params = new URLSearchParams({ offset: String(paging.offset), limit: String(paging.pageSize) })
  if (visibility !== 'all') params.set('source', visibility)
  if (status !== 'all') params.set('status', status)
  if (dispatch !== 'all') params.set('dispatch', dispatch)
  const teams = useQuery({ queryKey: [...key, params.toString()],
    queryFn: () => platformRequest<{ items: Team[]; total: number }>(path + '?' + params) })
  const rows = teams.data?.items ?? []
  const [selected, setSelected] = useState<Team | 'create' | null>(null)
  const agents = useQuery({ queryKey: ['agents', scope], queryFn: agentApi.list, enabled: selected !== null })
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
  const experts = agents.data?.items ?? []
  return (
    <section className='flex min-w-0 flex-col gap-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <TableFilter label='专家团可见性' allLabel='全部可见性' options={visibilityLabels} value={visibility} onChange={setVisibility} />
        <TableFilter label='专家团状态' allLabel='全部状态' options={publicationFilterOptions} value={status} onChange={setStatus} />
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
            <TableHead>名称</TableHead><TableHead>创建者</TableHead><TableHead>可见性</TableHead><TableHead>状态</TableHead>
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
                <TableCell><ScopeBadge scope={team.visibility === 'tenant' ? 'team' : 'private'} /></TableCell>
                <TableCell>{team.pending_action === 'delete'
                  ? <StatusBadge tone='warning'>待审核删除</StatusBadge>
                  : <StatusBadge tone={publicationTones[team.status]}>{publicationLabels[team.status]}</StatusBadge>}</TableCell>
                <TableCell>{team.tags.length ? <div className='flex flex-wrap gap-1'>{team.tags.map((tag) => <Badge key={tag} variant='outline'>{tag}</Badge>)}</div> : <span className='text-muted-foreground'>—</span>}</TableCell>
                <TableCell>{team.members.length} 位专家</TableCell>
                <TableCell className='text-sm text-muted-foreground'>
                  并发 {team.concurrency} · {team.auto_dispatch ? '自动调度' : '手动调度'}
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
          <SheetContent side='right' className='w-full gap-0 overflow-hidden sm:max-w-3xl' showCloseButton={!mutation.isPending}>
            <SheetHeader className='shrink-0 border-b pe-12'>
              <SheetTitle>{sharing ? '发布团队专家团' : selected === 'create' ? '新建专家团' : selected.can_edit && canWrite ? '编辑专家团' : '查看专家团'}</SheetTitle>
              <SheetDescription>{sharing ? '为团队副本配置专家成员及协作方式。' : '配置已发布的专家成员及协作方式。'}</SheetDescription>
            </SheetHeader>
            <TeamForm key={selected === 'create' ? 'create' : selected.id} team={selected === 'create' ? undefined : selected} experts={experts} tagOptions={rows.flatMap((row) => row.tags)}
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

function TeamForm({ team, experts, tagOptions, loadingExperts, expertsError, retryExperts, readOnly, sharing, busy, error, onSave, onClose, formId }: {
  team?: Team
  experts: AgentSummary[]
  tagOptions: string[]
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
    name: team.name, description: team.description,
    tags: team.tags, visibility: sharing ? 'tenant' : team.visibility, concurrency: team.concurrency,
    status: 'published',
    auto_dispatch: team.auto_dispatch, members: team.members,
  } : blank)
  const eligible = experts.filter((agent) => agent.status === 'published' && !isTemplate(agent.visibility) && !agent.pending_action &&
    (input.visibility === 'private' || agent.visibility === 'team'))
  const eligibleIds = new Set(eligible.map((agent) => agent.id))
  const unavailable = input.members.filter((id) => !eligibleIds.has(id))
  const validName = Boolean(input.name.trim())
  const validConcurrency = Number.isInteger(input.concurrency) && input.concurrency >= 1 && input.concurrency <= 100

  function update<K extends keyof TeamInput>(key: K, value: TeamInput[K]) {
    setInput((current) => ({ ...current, [key]: value }))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (validName && validConcurrency && input.members.length && !unavailable.length && !loadingExperts && !readOnly && !busy) onSave({ ...input, name: input.name.trim() })
  }

  return (
    <>
    <ScrollArea className='min-h-0 flex-1 px-4 py-4 pr-5' viewportClassName='p-1.5'>
    <form id={formId} className='flex flex-col gap-4' onSubmit={submit}>
      <fieldset disabled={busy || readOnly} className='grid min-w-0 gap-4 sm:grid-cols-2'>
        <Field className='min-w-0 gap-1.5'>
          <FieldLabel htmlFor={formId + '-name'} className='gap-0'>名称<RequiredMark /></FieldLabel>
          <Input id={formId + '-name'} required maxLength={128} value={input.name} onChange={(event) => update('name', event.target.value)} />
        </Field>
        <AgentTagPicker id={formId + '-tags'} options={tagOptions} value={input.tags}
          onChange={(tags) => update('tags', tags)} disabled={readOnly || busy} />
        <Field className='min-w-0 gap-1.5 sm:col-span-2'>
          <FieldLabel htmlFor={formId + '-description'}>描述</FieldLabel>
          <Textarea id={formId + '-description'} rows={3} maxLength={4096} value={input.description} onChange={(event) => update('description', event.target.value)} />
        </Field>
        <Field className='min-w-0 gap-1.5'>
          <FieldLabel htmlFor={formId + '-concurrency'} className='gap-0'>最大并发成员数<RequiredMark /></FieldLabel>
          <NumberInput id={formId + '-concurrency'} name='concurrency' min={1} max={100} step={1} smallStep={1}
            snapOnStep format={{ maximumFractionDigits: 0 }} required value={input.concurrency || null}
            disabled={readOnly || busy} onValueChange={(value) => update('concurrency', value ?? 0)} />
        </Field>
        <Field orientation='horizontal' className='self-end py-2'>
          <Switch id={formId + '-auto-dispatch'} checked={input.auto_dispatch} disabled={readOnly || busy}
            onCheckedChange={(checked) => update('auto_dispatch', checked)} />
          <FieldLabel htmlFor={formId + '-auto-dispatch'}>自动调度协作</FieldLabel>
        </Field>
        <div className='min-w-0 sm:col-span-2'>
          <AgentMemberPicker id={formId + '-members'} label='成员专家' agents={experts} eligible={eligible}
            value={input.members} onChange={(members) => update('members', members)}
            readOnly={readOnly} disabled={busy} loading={loadingExperts} error={expertsError} onRetry={retryExperts} />
        </div>
      </fieldset>
      {error && <Alert variant='destructive'><AlertDescription>{error.message}</AlertDescription></Alert>}
    </form>
    </ScrollArea>
    <SheetFooter className='shrink-0 flex-row flex-wrap justify-end border-t'>
      <Button type='button' variant='outline' disabled={busy} onClick={onClose}>{readOnly ? '关闭' : '取消'}</Button>
      {!readOnly && <Button type='submit' form={formId} disabled={busy || unavailable.length > 0 || loadingExperts || input.members.length === 0 || !validName || !validConcurrency}>{busy ? '正在保存…' : sharing ? '发布团队版' : team?.status === 'draft' ? '发布个人版' : '保存'}</Button>}
    </SheetFooter>
    </>
  )
}

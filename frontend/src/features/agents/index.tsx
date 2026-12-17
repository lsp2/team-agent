import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { WithdrawApprovalConfirmation } from '@/features/approvals/withdraw-confirmation'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { TableRowActions } from '@/components/table-row-actions'
import { TableEmptyState } from '@/components/table-empty-state'
import { formatTableDate } from '@/lib/table-date'
import { StatusBadge } from '@/components/status-badge'
import { UserDisplay } from '@/components/user-display'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { ScopeBadge } from '@/components/scope-badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { skillsApi, type HubConflict } from '@/features/skills/api'
import { agentApi, isTemplate, publicationLabels, publicationTones, type AgentDetail, type AgentInput, type AgentSummary } from './api'
import { publicationFilterOptions, visibilityGroup, visibilityOptions } from './list-filters'
import { AgentEditor } from './editor'

type Mode = { kind: 'new'; visibility: 'private' | 'private_template' } |
  { kind: 'view' | 'save-template'; id: string } |
  { kind: 'share'; id: string; direct?: boolean } |
  { kind: 'copy'; id: string; visibility: 'private' | 'team'; direct?: boolean } |
  { kind: 'publish-template'; id: string; direct: boolean }

export function AgentsPage({ canWrite, canShare, canCreateTeam, scope }: {
  canWrite: boolean; canShare: boolean; canCreateTeam: boolean; scope: string
}) {
  const queryClient = useQueryClient()
  const listKey = ['agents', scope] as const
  const [group, setGroup] = useState('agents')
  const [visibility, setVisibility] = useState('all')
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState<Mode | null>(null)
  const [confirming, setConfirming] = useState<AgentSummary>()
  const templates = group === 'templates'
  const groupName = templates ? '模板' : '智能体'
  const paging = useServerTablePage([group, visibility, status, search].join(':'))
  const params = new URLSearchParams({ kind: group, q: search, offset: String(paging.offset), limit: String(paging.pageSize) })
  if (visibility !== 'all') params.set('source', visibility)
  if (status !== 'all') params.set('status', status)
  const list = useQuery({ queryKey: [...listKey, 'page', params.toString()], queryFn: () => agentApi.page(params) })
  const rows = list.data?.items ?? []

  function saved(result?: AgentDetail) {
    if (mode && mode.kind !== 'new') {
      const detailKey = [...listKey, mode.id]
      if (mode.kind === 'view' && result?.id === mode.id) queryClient.setQueryData(detailKey, result)
    }
    void queryClient.invalidateQueries({ queryKey: listKey })
    void queryClient.invalidateQueries({ queryKey: ['skill-agents', scope] })
    void queryClient.invalidateQueries({ queryKey: ['skill-agent-bindings', scope] })
    void queryClient.invalidateQueries({ queryKey: ['skills'] })
    const resource = isTemplate(result?.visibility ?? (templates ? 'private_template' : 'private')) ? '模板' : '智能体'
    const action = mode?.kind === 'view' && result?.id === mode.id ? '保存' : '新建'
    toast.success(result?.status === 'pending' ? '已提交审核申请' : '已' + action + resource)
    void queryClient.invalidateQueries({ queryKey: ['approvals', scope] })
    if (result) {
      setGroup(isTemplate(result.visibility) ? 'templates' : 'agents')
      if (mode?.kind !== 'view') {
        setVisibility('all')
        setStatus('all')
        setSearch('')
      }
    }
    setMode(null)
  }

  async function remove(row: AgentSummary) {
    if (!row.delete_mode) throw new Error('此记录的删除权限已变更，请刷新列表')
    await agentApi.remove(row.id, row.version, row.delete_mode)
    void queryClient.invalidateQueries({ queryKey: listKey })
    void queryClient.invalidateQueries({ queryKey: ['skill-agents', scope] })
    void queryClient.invalidateQueries({ queryKey: ['skill-agent-bindings', scope] })
    void queryClient.invalidateQueries({ queryKey: ['approvals', scope] })
    toast.success(row.delete_mode === 'approval'
      ? '已提交审核申请' : isTemplate(row.visibility) ? '已删除模板' : '已删除智能体')
  }

  return (
    <section className='flex min-w-0 flex-col gap-4'>
      <Tabs value={group} onValueChange={value => { setGroup(value); setStatus('all') }}>
        <TabsList aria-label='智能体类型'>
          <TabsTrigger value='agents'>智能体</TabsTrigger>
          <TabsTrigger value='templates'>模板</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className='flex flex-wrap items-center gap-2'>
        <Input value={search} maxLength={128} onChange={(event) => setSearch(event.target.value)} aria-label='搜索智能体和模板' placeholder='搜索名称或标签' className='h-8 w-44' />
        <TableFilter label='按可见性筛选' allLabel='全部可见性' options={visibilityOptions} value={visibility} onChange={setVisibility} />
        <TableFilter label='按发布状态筛选' allLabel='全部状态' options={publicationFilterOptions} value={status} onChange={setStatus} />
        <TableRefresh busy={list.isFetching} refresh={() => void list.refetch()} />
        {canWrite && (
          <Button size='sm' className='ms-auto' onClick={() => setMode({ kind: 'new', visibility: templates ? 'private_template' : 'private' })}>
            <Plus aria-hidden='true' />新建{groupName}
          </Button>
        )}
      </div>
      {list.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载{groupName}…</p>}
      {list.isError && (
        <Alert variant='destructive'>
          <AlertDescription className='flex flex-wrap items-center gap-3'>
            {list.error.message}
            <Button variant='outline' size='sm' onClick={() => void list.refetch()}>重新加载</Button>
          </AlertDescription>
        </Alert>
      )}
      {list.isSuccess && (
        rows.length ? (
          <Table aria-label={groupName}>
            <TableHeader><TableRow>
              <TableHead>名称</TableHead><TableHead>创建者</TableHead>
              <TableHead>可见性</TableHead>{!templates && <TableHead>状态</TableHead>}
              <TableHead>创建日期</TableHead><TableHead>最后编辑日期</TableHead><TableHead className='text-right'>操作</TableHead>
            </TableRow></TableHeader>
            <TableBody>{rows.map((row) => <AgentRow key={row.id} row={row} canWrite={canWrite} canShare={canShare} canCreateTeam={canCreateTeam} onOpen={setMode} onRemove={setConfirming} />)}</TableBody>
          </Table>
        ) : <TableEmptyState />
      )}
      {confirming?.withdraw_approval_id && <WithdrawApprovalConfirmation id={confirming.withdraw_approval_id}
        name={confirming.name} scope={scope} publication={confirming.pending_action === 'publish'} close={() => setConfirming(undefined)} />}
      <TablePagination {...paging} pageCount={tablePageCount(list.data?.total, paging.pageSize)} pending={list.isFetching} />
      {confirming && !confirming.withdraw_approval_id && <DeleteConfirmation
        title={isTemplate(confirming.visibility) ? '删除模板' : '删除智能体'}
        name={confirming.name}
        consequence={(confirming.delete_mode === 'approval' ? '管理员通过审核后删除此团队版。' : '删除后无法恢复。') +
          (isTemplate(confirming.visibility) ? '' : '该智能体的长期记忆也会一并删除。')}
        close={() => setConfirming(undefined)} remove={() => remove(confirming)} />}
      {mode && (
        <AgentConfigSheet mode={mode} scope={scope} canWrite={canWrite}
          tagOptions={(list.data?.items ?? []).flatMap((row) => row.tags)} onClose={() => setMode(null)} onSaved={saved} />
      )}
    </section>
  )
}


function AgentRow({ row, canWrite, canShare, canCreateTeam, onOpen, onRemove }: {
  row: AgentSummary
  canWrite: boolean
  canShare: boolean
  canCreateTeam: boolean
  onOpen: (mode: Mode) => void
  onRemove: (row: AgentSummary) => void
}) {
  const template = isTemplate(row.visibility)
  const locked = row.pending_action !== null || row.status === 'pending'
  const actions = [
    ...(canWrite && template && !row.status ? [{ label: '从模板创建个人智能体', run: () => onOpen({ kind: 'copy', id: row.id, visibility: 'private' }) }] : []),
    ...(canWrite && (canCreateTeam || canShare) && template && !row.status ? [{
      label: '从模板创建团队智能体',
      run: () => onOpen({ kind: 'copy', id: row.id, visibility: 'team', direct: canCreateTeam }),
    }] : []),
    ...(canWrite && !template ? [{ label: '存为模板', run: () => onOpen({ kind: 'save-template', id: row.id }) }] : []),
    ...(row.can_create_team || row.can_share ? [{
      label: '发布团队版',
      run: () => onOpen({ kind: 'share', id: row.id, direct: row.can_create_team }),
    }] : []),
    ...(row.can_create_team_template || row.can_request_team_template ? [{
      label: '发布团队版',
      run: () => onOpen({ kind: 'publish-template', id: row.id, direct: row.can_create_team_template }),
    }] : []),
  ]
  const status = row.pending_action === 'delete'
    ? <StatusBadge tone='warning'>待审核删除</StatusBadge>
    : row.status && <StatusBadge tone={publicationTones[row.status]}>{publicationLabels[row.status]}</StatusBadge>
  return (
    <TableRow>
      <TableCell className='min-w-36 max-w-md'>
        <div className='flex flex-wrap items-center gap-2'>
          <span className='break-words font-medium'>{row.name}</span>
          {template && status}
        </div>
        {row.description && <p className='truncate text-sm text-muted-foreground' title={row.description}>{row.description}</p>}
        {row.tags.length > 0 && <p className='truncate text-xs text-muted-foreground'>{row.tags.join('、')}</p>}
      </TableCell>
      <TableCell><UserDisplay user={row.creator} fallbackUsername={row.creator_username} /></TableCell>
      <TableCell className='whitespace-nowrap'><ScopeBadge scope={visibilityGroup(row.visibility)} /></TableCell>
      {!template && <TableCell className='whitespace-nowrap'>{status ?? '—'}</TableCell>}
      <TableCell className='whitespace-nowrap'><time dateTime={row.created_at}>{formatTableDate(row.created_at)}</time></TableCell>
      <TableCell className='whitespace-nowrap'><time dateTime={row.updated_at}>{formatTableDate(row.updated_at)}</time></TableCell>
      <TableCell>
        <TableRowActions name={row.name} configure={() => onOpen({ kind: 'view', id: row.id })}
          actions={actions} locked={locked}
          remove={(locked ? row.withdraw_approval_id : row.can_delete) ? () => onRemove(row) : undefined} />
      </TableCell>
    </TableRow>
  )
}

function AgentConfigSheet({ mode, scope, canWrite, tagOptions, onClose, onSaved }: {
  mode: Mode
  scope: string
  canWrite: boolean
  tagOptions: string[]
  onClose: () => void
  onSaved: (result?: AgentDetail) => void
}) {
  const formId = useId()
  const id = mode.kind === 'new' ? null : mode.id
  const detail = useQuery({
    queryKey: ['agents', scope, id],
    enabled: id !== null,
    queryFn: () => agentApi.detail(id!),
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const newAgent = mode.kind === 'new'
  const [reloading, setReloading] = useState(false)
  const [generation, setGeneration] = useState(0)
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async ({ input, version }: { input?: AgentInput; version?: number }) => {
      if (mode.kind === 'new') return agentApi.create(input!)
      if (mode.kind === 'copy') return agentApi.instantiate(mode.id, version!, input!, mode.direct)
      if (mode.kind === 'share') return agentApi.share(mode.id, version!, input!, mode.direct)
      if (mode.kind === 'save-template') return agentApi.saveTemplate(mode.id, version!, input!)
      if (mode.kind === 'publish-template') return agentApi.publishTemplate(mode.id, version!, input!, mode.direct)
      return agentApi.edit(mode.id, version!, input!)
    },
    onSuccess: onSaved,
  })
  const title = mode.kind === 'share' ? '发布团队智能体' :
    mode.kind === 'copy' ? mode.visibility === 'team' ? '从模板创建团队智能体' : '从模板创建个人智能体' :
    mode.kind === 'save-template' ? '存为个人模板' : mode.kind === 'publish-template' ? '发布团队模板' :
    mode.kind === 'new' ? isTemplate(mode.visibility) ? '新建模板' : '新建智能体' : '配置详情'
  const [trigger] = useState(() => document.activeElement)
  const [conflict, setConflict] = useState<{ blocking: boolean; items: HubConflict[] }>()
  const [pendingSave, setPendingSave] = useState<{ input: AgentInput; version?: number }>()
  const [overwriting, setOverwriting] = useState(false)
  const description = mode.kind === 'share' || mode.kind === 'publish-template' ? '创建独立的团队副本。' :
    mode.kind === 'copy' ? '基于此模板配置新智能体。' :
    '配置模型、能力和运行参数。'
  const ready = newAgent || (detail.isSuccess && !reloading)

  async function reload() {
    setReloading(true)
    mutation.reset()
    await detail.refetch()
    setGeneration((value) => value + 1)
    setReloading(false)
  }

  async function submit(input: AgentInput, version?: number) {
    const publishingTeam = mode.kind === 'share' || mode.kind === 'publish-template'
      || (mode.kind === 'copy' && mode.visibility === 'team')
    if (!publishingTeam) return mutation.mutate({ input, version })
    const ids = input.capabilities.skills
    if (!ids.length) return mutation.mutate({ input, version })
    try {
      const { items } = await skillsApi.hubConflicts(ids)
      if (!items.length) return mutation.mutate({ input, version })
      setConflict({ blocking: items.some((item) => item.owner === 'other'), items })
      setPendingSave({ input, version })
    } catch (error) {
      toast.error('技能同名检查失败', { description: error instanceof Error ? error.message : '请重试。' })
    }
  }

  async function confirmOverwrite() {
    if (!pendingSave || !conflict) return
    setOverwriting(true)
    try {
      for (const item of conflict.items) {
        if (item.owner === 'self') await skillsApi.publish(item.skill_id, true)
      }
      setConflict(undefined)
      mutation.mutate(pendingSave)
      setPendingSave(undefined)
    } catch (error) {
      toast.error('覆盖 SkillHub 技能失败', { description: error instanceof Error ? error.message : '请重试。' })
    } finally {
      setOverwriting(false)
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose() }}>
      <SheetContent side='right' showCloseButton={!mutation.isPending} className='w-full gap-0 overflow-hidden sm:max-w-3xl'
        onCloseAutoFocus={(event) => {
          if (trigger instanceof HTMLElement && trigger.isConnected) {
            event.preventDefault()
            trigger.focus()
          }
        }}>
        <SheetHeader className='shrink-0 border-b pe-12'>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        {id && (detail.isPending || reloading) && <p role='status' className='p-4 text-sm text-muted-foreground'>正在加载详情…</p>}
        {id && detail.isError && (
          <Alert variant='destructive' className='mx-4 mt-4 w-auto'><AlertDescription className='flex flex-wrap gap-3'>
            {detail.error.message}
            <Button size='sm' variant='outline' onClick={() => void reload()}>重新加载</Button>
          </AlertDescription></Alert>
        )}
        {ready && (
          <VersionedEditor key={generation}
            detail={detail.data}
            mode={mode}
            scope={scope}
            canWrite={canWrite}
            tagOptions={tagOptions}
            busy={mutation.isPending}
            error={mutation.error}
            onCancel={onClose}
            onReload={() => void reload()}
            onSave={(input, version) => void submit(input, version)} formId={formId} />
        )}
        {conflict && <AlertDialog open onOpenChange={(open) => { if (!open && !overwriting) { setConflict(undefined); setPendingSave(undefined) } }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{conflict.blocking ? '无法共享到团队版' : '覆盖 SkillHub 同名技能'}</AlertDialogTitle>
              <AlertDialogDescription>
                {conflict.blocking
                  ? '当前绑定的个人技能存在和 SkillHub 的同名技能，无法共享：'
                  : '以下个人技能与你在 SkillHub 发布的技能同名，发布团队版将用个人版本覆盖 SkillHub 中的现有技能：'}
                {conflict.items.map((item) => item.name).join('、')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel asChild>
                <Button variant='outline' disabled={overwriting}>{conflict.blocking ? '知道了' : '取消'}</Button>
              </AlertDialogCancel>
              {!conflict.blocking && <Button disabled={overwriting} onClick={() => void confirmOverwrite()}>
                {overwriting ? '处理中…' : '确认覆盖并发布'}
              </Button>}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>}
      </SheetContent>
    </Sheet>
  )
}

function VersionedEditor({ detail, mode, canWrite, onSave, ...props }: {
  detail?: AgentDetail
  mode: Mode
  scope: string
  canWrite: boolean
  tagOptions: string[]
  busy: boolean
  error: Error | null
  onCancel: () => void
  onReload: () => void
  onSave: (input: AgentInput, version?: number) => void
  formId: string
}) {
  const [snapshot] = useState(detail)
  return <AgentEditor {...props}
    detail={snapshot}
    newVisibility={mode.kind === 'new' ? mode.visibility : mode.kind === 'copy' ? mode.visibility : mode.kind === 'share' ? 'team' :
      mode.kind === 'save-template' ? 'private_template' : mode.kind === 'publish-template' ? 'template' : undefined}
    submitLabel={mode.kind === 'publish-template' || mode.kind === 'share' ? '发布团队版' :
      mode.kind === 'copy' ? mode.visibility === 'team' ? '发布团队版' : '创建个人智能体' :
      mode.kind === 'view' && snapshot?.status === 'draft' && snapshot.visibility === 'private' ? '发布个人版' : undefined}
    copying={mode.kind === 'copy'}
    requireProvider={mode.kind === 'new'}
    readOnly={!canWrite || (mode.kind === 'view' && !snapshot?.can_edit)}
    onSave={(input) => onSave(input, snapshot?.version)} />
}

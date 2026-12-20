import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { WithdrawApprovalConfirmation } from '@/features/approvals/withdraw-confirmation'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { OverflowTags } from '@/components/overflow-tags'
import { TableEmptyState } from '@/components/table-empty-state'
import { formatTableDate } from '@/lib/table-date'
import { Badge } from '@/components/ui/badge'
import { UserDisplay } from '@/components/user-display'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Ellipsis, LayoutTemplate, Plus } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ItemMedia } from '@/components/ui/item'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { skillsApi, type HubConflict } from '@/features/skills/api'
import { agentApi, isTemplate, publicationLabels, type AgentDetail, type AgentInput, type AgentSummary } from './api'
import { agentPublicationFilterOptions, visibilityGroup } from './list-filters'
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
  const [group, setGroup] = useState('private')
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState<Mode | null>(null)
  const [confirming, setConfirming] = useState<AgentSummary>()
  const paging = useServerTablePage([group, status, search].join(':'))
  const params = new URLSearchParams({ source: group, q: search, offset: String(paging.offset), limit: String(paging.pageSize) })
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
    const resource = isTemplate(result?.visibility ?? (mode?.kind === 'new' ? mode.visibility : 'private')) ? '草稿' : '智能体'
    const action = mode?.kind === 'view' && result?.id === mode.id ? '保存' : '新建'
    toast.success(result?.status === 'pending' ? '已提交审核申请' : '已' + action + resource)
    void queryClient.invalidateQueries({ queryKey: ['approvals', scope] })
    if (result) {
      setGroup(visibilityGroup(result.visibility))
      if (mode?.kind !== 'view') {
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
      ? '已提交审核申请' : isTemplate(row.visibility) ? '已删除草稿' : '已删除智能体')
  }

  return (
    <section className='flex w-full min-w-0 flex-col gap-4'>
      <Tabs value={group} onValueChange={value => { setGroup(value); setStatus('all') }}>
        <TabsList aria-label='智能体类型'>
          <TabsTrigger value='private'>个人</TabsTrigger>
          <TabsTrigger value='team'>团队</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className='flex flex-wrap items-center gap-2'>
        <Input value={search} maxLength={128} onChange={(event) => setSearch(event.target.value)} aria-label='搜索智能体' placeholder='搜索名称或标签' className='h-8 w-44' />
        <TableFilter label='按状态筛选' allLabel='全部状态' options={agentPublicationFilterOptions} value={status} onChange={setStatus} />
        <TableRefresh busy={list.isFetching} refresh={() => void list.refetch()} />
        {canWrite && group === 'private' && (
          <div className='ms-auto flex items-center gap-2'>
            <Button size='sm' variant='outline' onClick={() => setMode({ kind: 'new', visibility: 'private_template' })}>
              <Plus aria-hidden='true' />新建草稿
            </Button>
            <Button size='sm' onClick={() => setMode({ kind: 'new', visibility: 'private' })}>
              <Plus aria-hidden='true' />新建智能体
            </Button>
          </div>
        )}
      </div>
      {list.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载智能体…</p>}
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
          <div role='list' aria-label={group === 'private' ? '个人智能体' : '团队智能体'}
            className='grid w-full min-w-0 max-w-full auto-rows-fr grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-4 [contain:inline-size]'>
            {rows.map((row) => <AgentCard key={row.id} row={row} canWrite={canWrite} canShare={canShare}
              canCreateTeam={canCreateTeam} onOpen={setMode} onRemove={setConfirming} />)}
          </div>
        ) : <TableEmptyState />
      )}
      {confirming?.withdraw_approval_id && <WithdrawApprovalConfirmation id={confirming.withdraw_approval_id}
        name={confirming.name} scope={scope} publication={confirming.pending_action === 'publish'} close={() => setConfirming(undefined)} />}
      <TablePagination {...paging} pageCount={tablePageCount(list.data?.total, paging.pageSize)} pending={list.isFetching} />
      {confirming && !confirming.withdraw_approval_id && <DeleteConfirmation
        title={isTemplate(confirming.visibility) ? '删除草稿' : '删除智能体'}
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


function AgentCard({ row, canWrite, canShare, canCreateTeam, onOpen, onRemove }: {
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
    ...(canWrite && template && !row.status ? [{ label: '从草稿创建个人智能体', run: () => onOpen({ kind: 'copy', id: row.id, visibility: 'private' }) }] : []),
    ...(canWrite && (canCreateTeam || canShare) && template && !row.status ? [{
      label: '从草稿创建团队智能体',
      run: () => onOpen({ kind: 'copy', id: row.id, visibility: 'team', direct: canCreateTeam }),
    }] : []),
    ...(canWrite && !template ? [{ label: '存为草稿', run: () => onOpen({ kind: 'save-template', id: row.id }) }] : []),
    ...(row.can_create_team || row.can_share ? [{
      label: '发布团队版',
      run: () => onOpen({ kind: 'share', id: row.id, direct: row.can_create_team }),
    }] : []),
    ...(row.can_create_team_template || row.can_request_team_template ? [{
      label: '发布团队版',
      run: () => onOpen({ kind: 'publish-template', id: row.id, direct: row.can_create_team_template }),
    }] : []),
  ]
  const publication = row.pending_action === 'delete' ? 'pending_delete' : row.status ?? 'draft'
  const statusLabel = publication === 'pending_delete' ? '待审核删除' : publicationLabels[publication]
  const statusDot = {
    draft: 'bg-muted-foreground',
    published: 'bg-emerald-500',
    pending: 'bg-amber-500',
    rejected: 'bg-destructive',
    pending_delete: 'bg-amber-500',
  }[publication]
  const Icon = template ? LayoutTemplate : Bot
  const configureTarget = useRef<HTMLButtonElement>(null)
  const menuActions = locked ? [] : actions
  const removable = Boolean(locked ? row.withdraw_approval_id : row.can_delete)

  function configure() {
    if (locked) return
    configureTarget.current?.focus()
    onOpen({ kind: 'view', id: row.id })
  }

  return (
    <Card role='listitem' className={cn('w-full min-w-0 max-w-full gap-4 py-5',
      !locked && 'cursor-pointer transition-[background-color,border-color,box-shadow] hover:border-ring/40 hover:bg-accent/20 hover:shadow-md')}
      onClick={(event) => {
        const target = event.target as HTMLElement
        if (!event.currentTarget.contains(target) || target.closest('button, a, [role="menuitem"]')) return
        configure()
      }}>
      <CardHeader className='flex min-w-0 flex-row items-center gap-3 px-5'>
        <ItemMedia variant='icon' className='size-11' aria-hidden='true'><Icon className='size-5' /></ItemMedia>
        <div className='min-w-0 flex-1 space-y-1'>
          <CardTitle className='min-w-0 leading-snug'>
            {locked ? <span className='block truncate' title={row.name}>{row.name}</span> :
              <button ref={configureTarget} type='button' title={row.name} aria-label={'配置 ' + row.name}
                className='block w-full cursor-pointer truncate rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                onClick={configure}>{row.name}</button>}
          </CardTitle>
          <Badge variant='ghost' className='gap-1.5 border-0 px-0 py-0 font-normal text-muted-foreground'>
            <span aria-hidden='true' className={cn('size-1.5 shrink-0 rounded-full', statusDot)} />
            {statusLabel}
          </Badge>
        </div>
        <div className='shrink-0 self-start' onClick={(event) => event.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type='button' size='icon-sm' variant='ghost' title='更多' aria-label={'更多操作 ' + row.name}
                disabled={!removable && !menuActions.length}>
                <Ellipsis aria-hidden='true' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end'>
              {menuActions.map(({ label, run }) => <DropdownMenuItem key={label} onSelect={run}>{label}</DropdownMenuItem>)}
              {removable && menuActions.length > 0 && <DropdownMenuSeparator />}
              {removable && <DropdownMenuItem variant='destructive' onSelect={() => onRemove(row)}>
                {locked ? '撤消申请' : '删除'}
              </DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </CardHeader>
      <CardContent className='flex w-full min-w-0 flex-1 flex-col gap-3 px-5'>
        <CardDescription className='line-clamp-2 h-10 min-w-0 break-words leading-5' title={row.description || undefined}>
          {row.description?.trim() || '无描述'}
        </CardDescription>
        {row.tags.length > 0 && <OverflowTags tags={row.tags} />}
        <div className='mt-auto flex min-w-0 items-center gap-2 border-t pt-3 text-xs text-muted-foreground'>
          <div className='min-w-0 flex-1 [&>button]:w-full'>
            <UserDisplay user={row.creator} fallbackUsername={row.creator_username} />
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <time dateTime={row.updated_at} tabIndex={0} className='shrink-0 whitespace-nowrap text-xs text-muted-foreground'>
                {formatTableDate(row.updated_at)}
              </time>
            </TooltipTrigger>
            <TooltipContent>
              <p>创建日期 {formatTableDate(row.created_at)}</p>
              <p>最后编辑 {formatTableDate(row.updated_at)}</p>
            </TooltipContent>
          </Tooltip>
        </div>
      </CardContent>
    </Card>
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
    mode.kind === 'copy' ? mode.visibility === 'team' ? '从草稿创建团队智能体' : '从草稿创建个人智能体' :
    mode.kind === 'save-template' ? '存为个人草稿' : mode.kind === 'publish-template' ? '发布团队草稿' :
    mode.kind === 'new' ? isTemplate(mode.visibility) ? '新建草稿' : '新建智能体' : '配置详情'
  const [trigger] = useState(() => document.activeElement)
  const [conflict, setConflict] = useState<{ blocking: boolean; items: HubConflict[] }>()
  const [pendingSave, setPendingSave] = useState<{ input: AgentInput; version?: number }>()
  const [overwriting, setOverwriting] = useState(false)
  const description = mode.kind === 'share' || mode.kind === 'publish-template' ? '创建独立的团队副本。' :
    mode.kind === 'copy' ? '基于此草稿配置新智能体。' :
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

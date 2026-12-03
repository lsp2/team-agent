import { ResourceCreator } from '@/components/username-avatar'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { agentApi, publicationLabels, type AgentDetail, type AgentInput, type AgentSummary, type Visibility } from './api'
import { AgentEditor, visibilityLabels } from './editor'

type Mode = { kind: 'new'; visibility: Visibility } | { kind: 'view' | 'copy' | 'share'; id: string }

export function AgentsPage({ canWrite, canShare, canCreateTemplate, scope }: {
  canWrite: boolean; canShare: boolean; canCreateTemplate: boolean; scope: string
}) {
  const queryClient = useQueryClient()
  const listKey = ['agents', scope] as const
  const list = useQuery({ queryKey: listKey, queryFn: agentApi.list })
  const [group, setGroup] = useState('agents')
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState<Mode | null>(null)
  const [confirming, setConfirming] = useState<{ row: AgentSummary; action: 'delete' | 'unshare' }>()
  const templates = group === 'templates'
  const groupName = group === 'templates' ? '模板' : '智能体'
  const term = search.trim().toLowerCase()
  const rows = (list.data?.items ?? []).filter((row) =>
    (row.visibility === 'template') === (group === 'templates') &&
    [row.name, row.description, ...row.tags].some((value) => value.toLowerCase().includes(term))
  )

  function saved(result?: AgentDetail) {
    if (mode && mode.kind !== 'new') {
      const detailKey = [...listKey, mode.id]
      if (mode.kind === 'view' && result?.id === mode.id) queryClient.setQueryData(detailKey, result)
    }
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true })
    void queryClient.invalidateQueries({ queryKey: ['skill-agents', scope] })
    void queryClient.invalidateQueries({ queryKey: ['skill-agent-bindings', scope] })
    void queryClient.invalidateQueries({ queryKey: ['skills', scope] })
    const resource = (result?.visibility ?? (group === 'templates' ? 'template' : 'private')) === 'template' ? '模板' : '智能体'
    const action = mode?.kind === 'view' && result?.id === mode.id ? '保存' : '新建'
    toast.success(result?.status === 'pending' ? '已提交审核申请' : '已' + action + resource)
    void queryClient.invalidateQueries({ queryKey: ['approvals', scope] })
    if (result) setGroup(result.visibility === 'template' ? 'templates' : 'agents')
    setMode(null)
  }

  async function confirmAction(row: AgentSummary, action: 'delete' | 'unshare') {
    if (action === 'unshare') await agentApi.unshare(row.id, row.version)
    else await agentApi.remove(row.id, row.version)
    void queryClient.invalidateQueries({ queryKey: listKey })
    void queryClient.invalidateQueries({ queryKey: ['skill-agents', scope] })
    void queryClient.invalidateQueries({ queryKey: ['skill-agent-bindings', scope] })
    void queryClient.invalidateQueries({ queryKey: ['approvals', scope] })
    toast.success(action === 'unshare' || row.visibility === 'template' || row.visibility === 'team' && row.status === 'published'
      ? '已提交审核申请' : '已删除智能体')
  }

  return (
    <section className='flex min-w-0 flex-col gap-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <Tabs value={group} onValueChange={setGroup}>
          <TabsList aria-label='智能体类型'>
            <TabsTrigger value='agents'>智能体</TabsTrigger>
            <TabsTrigger value='templates'>模板</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className='flex flex-wrap items-center gap-2'>
          <Input value={search} onChange={(event) => setSearch(event.target.value)} aria-label='搜索智能体和模板' placeholder='搜索名称或标签' className='w-44' />
          {canWrite && (!templates || canCreateTemplate) && (
            <Button onClick={() => setMode({ kind: 'new', visibility: group === 'templates' ? 'template' : 'private' })}>
              <Plus aria-hidden='true' />新建{groupName}
            </Button>
          )}
        </div>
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
              {!templates && <><TableHead>可见性</TableHead><TableHead>状态</TableHead></>}
              <TableHead>创建日期</TableHead><TableHead>最后编辑日期</TableHead><TableHead className='text-right'>操作</TableHead>
            </TableRow></TableHeader>
            <TableBody>{rows.map((row) => <AgentRow key={row.id} row={row} canWrite={canWrite} onOpen={setMode} onAction={(row, action) => setConfirming({ row, action })} />)}</TableBody>
          </Table>
        ) : <div className='rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground'>
          {term ? '没有符合搜索条件的结果' : '暂无' + groupName}
        </div>
      )}
      {confirming && <DeleteConfirmation
        title={confirming.action === 'unshare' ? '取消共享智能体' : confirming.row.visibility === 'template' ? '删除模板' : '删除智能体'}
        action={confirming.action === 'unshare' ? '取消共享' : '删除'}
        name={confirming.row.name}
        consequence={confirming.action === 'unshare' || confirming.row.visibility === 'template' ||
          confirming.row.visibility === 'team' && confirming.row.status === 'published'
          ? '管理员通过审核后生效。' : '删除后无法恢复。'}
        close={() => setConfirming(undefined)} remove={() => confirmAction(confirming.row, confirming.action)} />}
      {mode && (
        <AgentConfigSheet mode={mode} scope={scope} canWrite={canWrite} canShare={canShare} canCreateTemplate={canCreateTemplate} onClose={() => setMode(null)} onSaved={saved} />
      )}
    </section>
  )
}

const dates = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

function AgentRow({ row, canWrite, onOpen, onAction }: {
  row: AgentSummary
  canWrite: boolean
  onOpen: (mode: Mode) => void
  onAction: (row: AgentSummary, action: 'delete' | 'unshare') => void
}) {
  return (
    <TableRow>
      <TableCell className='min-w-36 max-w-md'>
        <span className='block break-words font-medium'>{row.name}</span>
        {row.description && <p className='truncate text-sm text-muted-foreground' title={row.description}>{row.description}</p>}
        {row.tags.length > 0 && <p className='truncate text-xs text-muted-foreground'>{row.tags.join('、')}</p>}
      </TableCell>
      <TableCell><ResourceCreator username={row.creator_username} /></TableCell>
      {row.visibility !== 'template' && <>
        <TableCell className='whitespace-nowrap'><Badge variant='outline'>{visibilityLabels[row.visibility]}</Badge></TableCell>
        <TableCell className='whitespace-nowrap'>
          {row.status && <Badge variant={row.status === 'published' ? 'secondary' : 'outline'}>{publicationLabels[row.status]}</Badge>}
        </TableCell>
      </>}
      <TableCell className='whitespace-nowrap'><time dateTime={row.created_at}>{dates.format(new Date(row.created_at))}</time></TableCell>
      <TableCell className='whitespace-nowrap'><time dateTime={row.updated_at}>{dates.format(new Date(row.updated_at))}</time></TableCell>
      <TableCell>
        <div className='flex justify-end gap-1 whitespace-nowrap'>
          <Button variant='ghost' size='sm' aria-label={(canWrite && row.can_edit ? '编辑 ' : '查看 ') + row.name}
            onClick={() => onOpen({ kind: 'view', id: row.id })}>{canWrite && row.can_edit ? '编辑' : '查看'}</Button>
          {canWrite && row.visibility === 'template' &&
            <Button size='sm' variant='ghost' aria-label={'使用模板 ' + row.name} onClick={() => onOpen({ kind: 'copy', id: row.id })}>使用模板</Button>}
          {row.can_share && <Button size='sm' variant='ghost' onClick={() => onOpen({ kind: 'share', id: row.id })}>共享</Button>}
          {row.can_unshare && <Button size='sm' variant='ghost' onClick={() => onAction(row, 'unshare')}>取消共享</Button>}
          {row.can_delete && <Button size='sm' variant='ghost' className='text-destructive'
            aria-label={'删除 ' + row.name} onClick={() => onAction(row, 'delete')}>删除</Button>}
          {row.pending_action && row.pending_action !== 'publish' &&
            <Badge variant='outline'>{row.pending_action === 'delete' ? '待审核删除' : '待审核取消共享'}</Badge>}
        </div>
      </TableCell>
    </TableRow>
  )
}

function AgentConfigSheet({ mode, scope, canWrite, canShare, canCreateTemplate, onClose, onSaved }: {
  mode: Mode
  scope: string
  canWrite: boolean
  canShare: boolean
  canCreateTemplate: boolean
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
  const [reloading, setReloading] = useState(false)
  const [generation, setGeneration] = useState(0)
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async ({ input, version }: { input?: AgentInput; version?: number }) => {
      if (mode.kind === 'new' || input?.visibility === 'template' && detail.data?.visibility !== 'template') return agentApi.create(input!)
      if (mode.kind === 'copy') return agentApi.instantiate(mode.id, version!, input!)
      if (mode.kind === 'share') return agentApi.share(mode.id, version!, input!)
      return agentApi.edit(mode.id, version!, input!)
    },
    onSuccess: onSaved,
  })
  const title = mode.kind === 'share' ? '共享智能体' : mode.kind === 'copy' ? '从模板新建智能体' :
    mode.kind === 'new' ? mode.visibility === 'template' ? '新建模板' : '新建智能体' : '配置详情'
  const [trigger] = useState(() => document.activeElement)
  const description = mode.kind === 'share' ? '提交一个团队副本供管理员审核。' :
    mode.kind === 'copy' ? '根据模板配置新智能体并提交审核。' :
    '查看或设置访问权限、能力和运行参数。'
  const ready = mode.kind === 'new' || (detail.isSuccess && !reloading)

  async function reload() {
    setReloading(true)
    mutation.reset()
    await detail.refetch()
    setGeneration((value) => value + 1)
    setReloading(false)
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
            canWrite={canWrite}
            canShare={canShare}
            canCreateTemplate={canCreateTemplate}
            busy={mutation.isPending}
            error={mutation.error}
            onCancel={onClose}
            onReload={() => void reload()}
            onSave={(input, version) => mutation.mutate({ input, version })} formId={formId} />
        )}
      </SheetContent>
    </Sheet>
  )
}

function VersionedEditor({ detail, mode, canWrite, onSave, ...props }: {
  detail?: AgentDetail
  mode: Mode
  canWrite: boolean
  canShare: boolean
  canCreateTemplate: boolean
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
    newVisibility={mode.kind === 'new' ? mode.visibility : mode.kind === 'copy' ? 'private' : mode.kind === 'share' ? 'team' : undefined}
    copying={mode.kind === 'copy'}
    sharing={mode.kind === 'share'}
    readOnly={!canWrite || (mode.kind === 'view' && !snapshot?.can_edit)}
    onSave={(input) => onSave(input, snapshot?.version)} />
}

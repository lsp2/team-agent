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
import { agentApi, AgentRequestError, type AgentDetail, type AgentInput, type AgentSummary, type Visibility } from './api'
import { AgentEditor, visibilityLabels } from './editor'

type Mode = { kind: 'new'; visibility: Visibility } | { kind: 'view' | 'copy'; id: string }

export function AgentsPage({ canWrite, scope }: { canWrite: boolean; scope: string }) {
  const queryClient = useQueryClient()
  const listKey = ['agents', scope] as const
  const list = useQuery({ queryKey: listKey, queryFn: agentApi.list })
  const [group, setGroup] = useState('agents')
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState<Mode | null>(null)
  const [removing, setRemoving] = useState<AgentSummary>()
  const groupName = group === 'templates' ? '模板' : '智能体'
  const term = search.trim().toLowerCase()
  const rows = (list.data?.items ?? []).filter((row) =>
    (row.visibility === 'template') === (group === 'templates') &&
    [row.name, row.description, ...row.tags].some((value) => value.toLowerCase().includes(term))
  )

  function saved(result?: AgentDetail) {
    if (mode && mode.kind !== 'new') {
      const detailKey = [...listKey, mode.id]
      if (mode.kind === 'view' && result) queryClient.setQueryData(detailKey, result)
    }
    void queryClient.invalidateQueries({ queryKey: listKey, exact: true })
    void queryClient.invalidateQueries({ queryKey: ['skill-agents', scope] })
    void queryClient.invalidateQueries({ queryKey: ['skill-agent-bindings', scope] })
    void queryClient.invalidateQueries({ queryKey: ['skills', scope] })
    const resource = (result?.visibility ?? (group === 'templates' ? 'template' : 'private')) === 'template' ? '模板' : '智能体'
    const action = mode?.kind === 'view' ? '保存' : '新建'
    toast.success('已' + action + resource)
    if (result) setGroup(result.visibility === 'template' ? 'templates' : 'agents')
    setMode(null)
  }

  async function remove(row: AgentSummary) {
    try {
      await agentApi.remove(row.id, row.version)
    } catch (error) {
      if (error instanceof AgentRequestError && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: listKey, exact: true })
      }
      throw error
    }
    queryClient.removeQueries({ queryKey: [...listKey, row.id], exact: true })
    await queryClient.invalidateQueries({ queryKey: listKey, exact: true })
    toast.success(row.visibility === 'template' ? '已删除模板' : '已删除智能体')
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
          {canWrite && (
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
              <TableHead>名称</TableHead><TableHead>创建者</TableHead><TableHead>可见性</TableHead><TableHead>状态</TableHead><TableHead className='text-right'>操作</TableHead>
            </TableRow></TableHeader>
            <TableBody>{rows.map((row) => <AgentRow key={row.id} row={row} canWrite={canWrite} onOpen={setMode} onRemove={setRemoving} />)}</TableBody>
          </Table>
        ) : <div className='rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground'>
          {term ? '没有符合搜索条件的结果' : '暂无' + groupName}
        </div>
      )}
      {removing && <DeleteConfirmation title={removing.visibility === 'template' ? '删除模板' : '删除智能体'}
        name={removing.name} consequence='删除后无法恢复。'
        close={() => setRemoving(undefined)} remove={() => remove(removing)} />}
      {mode && (
        <AgentConfigSheet mode={mode} scope={scope} canWrite={canWrite} onClose={() => setMode(null)} onSaved={saved} />
      )}
    </section>
  )
}

function AgentRow({ row, canWrite, onOpen, onRemove }: {
  row: AgentSummary
  canWrite: boolean
  onOpen: (mode: Mode) => void
  onRemove: (row: AgentSummary) => void
}) {
  return (
    <TableRow>
      <TableCell className='min-w-36 max-w-md'>
        <span className='block break-words font-medium'>{row.name}</span>
        {row.description && <p className='truncate text-sm text-muted-foreground' title={row.description}>{row.description}</p>}
        {row.tags.length > 0 && <p className='truncate text-xs text-muted-foreground'>{row.tags.join('、')}</p>}
      </TableCell>
      <TableCell><ResourceCreator username={row.creator_username} /></TableCell>
      <TableCell className='whitespace-nowrap'><Badge variant='outline'>{visibilityLabels[row.visibility]}</Badge></TableCell>
      <TableCell className='whitespace-nowrap'>
        <Badge variant={row.status === 'published' ? 'secondary' : 'outline'}>{row.status === 'published' ? '已发布' : '草稿'}</Badge>
      </TableCell>
      <TableCell>
        <div className='flex justify-end gap-1 whitespace-nowrap'>
          <Button variant='ghost' size='sm' aria-label={(canWrite && row.can_edit ? '编辑 ' : '查看 ') + row.name}
            onClick={() => onOpen({ kind: 'view', id: row.id })}>{canWrite && row.can_edit ? '编辑' : '查看'}</Button>
          {canWrite && row.visibility === 'template' &&
            <Button size='sm' variant='ghost' aria-label={'使用模板 ' + row.name} onClick={() => onOpen({ kind: 'copy', id: row.id })}>使用模板</Button>}
          {canWrite && row.can_edit &&
            <Button size='sm' variant='ghost' className='text-destructive' aria-label={'删除 ' + row.name}
              onClick={() => onRemove(row)}>删除</Button>}
        </div>
      </TableCell>
    </TableRow>
  )
}

function AgentConfigSheet({ mode, scope, canWrite, onClose, onSaved }: {
  mode: Mode
  scope: string
  canWrite: boolean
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
      if (mode.kind === 'new') return agentApi.create(input!)
      if (mode.kind === 'copy') return agentApi.instantiate(mode.id, version!, input!)
      return agentApi.edit(mode.id, version!, input!)
    },
    onSuccess: onSaved,
  })
  const title = mode.kind === 'copy' ? '从模板新建智能体' :
    mode.kind === 'new' ? mode.visibility === 'template' ? '新建模板' : '新建智能体' : '配置详情'
  const [trigger] = useState(() => document.activeElement)
  const description = mode.kind === 'copy' ? '可调整模板配置并保存为独立智能体。API Key 需单独配置。' :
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
    newVisibility={mode.kind === 'new' ? mode.visibility : mode.kind === 'copy' ? 'private' : undefined}
    copying={mode.kind === 'copy'}
    readOnly={!canWrite || (mode.kind === 'view' && !snapshot?.can_edit)}
    onSave={(input) => onSave(input, snapshot?.version)} />
}

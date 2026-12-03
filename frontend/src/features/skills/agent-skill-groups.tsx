import { WithdrawApprovalConfirmation } from '@/features/approvals/withdraw-confirmation'
import { Trash2 } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { EmptyView } from '@/components/empty-view'
import { StatusBadge } from '@/components/status-badge'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { isTemplate } from '@/features/agents/api'
import { visibilityGroup, visibilityOptions } from '@/features/agents/list-filters'
import { skillsApi, type SkillAgent } from './api'

export function AgentSkillGroups({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const [group, setGroup] = useState('agents')
  const [visibility, setVisibility] = useState('all')
  const [enabled, setEnabled] = useState('all')
  const [selected, setSelected] = useState<SkillAgent>()
  const [withdrawing, setWithdrawing] = useState<SkillAgent>()
  const trigger = useRef<HTMLButtonElement>(null)
  const groups = useQuery({
    queryKey: ['skill-agents', scope, enabled],
    queryFn: () => skillsApi.agents(enabled),
  })
  const templates = group === 'templates'
  const groupName = templates ? '模板' : '智能体'
  const rows = (groups.data?.items ?? []).filter(row => isTemplate(row.visibility) === templates
    && (visibility === 'all' || visibilityGroup(row.visibility) === visibility))
  const target = groups.data?.items.find(row => row.id === selected?.id) ?? selected

  return <section className='grid gap-3'>
    <Tabs value={group} onValueChange={setGroup}>
      <TabsList aria-label='技能绑定对象'>
        <TabsTrigger value='agents'>智能体</TabsTrigger>
        <TabsTrigger value='templates'>模板</TabsTrigger>
      </TabsList>
    </Tabs>
    <div className='flex flex-wrap items-center gap-2'>
      <TableFilter label='绑定对象可见性' allLabel='全部' options={visibilityOptions} value={visibility} onChange={setVisibility} />
      <TableFilter label='绑定启用情况' allLabel='全部启用情况' options={{ enabled: '已启用', disabled: '未启用' }} value={enabled} onChange={setEnabled} />
      <TableRefresh busy={groups.isFetching} refresh={() => void groups.refetch()} />
    </div>
    {groups.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载{groupName}…</p>}
    {groups.isError && <Alert variant='destructive'><AlertDescription>{groups.error.message}</AlertDescription></Alert>}
    {groups.isSuccess && (rows.length ? <Table aria-label={groupName + '技能分组'}>
      <TableHeader><TableRow>
        <TableHead>名称</TableHead><TableHead>可见性</TableHead><TableHead>绑定技能</TableHead>
        <TableHead>已启用</TableHead><TableHead className='text-right'>操作</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(row => <TableRow key={row.id}>
        <TableCell className='font-medium'><div className='flex flex-wrap items-center gap-2'>
          {row.name}
          {row.pending_action && <StatusBadge tone='warning'>{row.pending_action === 'publish' ? '待审核' : '待审核删除'}</StatusBadge>}
        </div></TableCell>
        <TableCell><Badge variant='outline'>{visibilityOptions[visibilityGroup(row.visibility)]}</Badge></TableCell>
        <TableCell>{row.bindings}</TableCell><TableCell>{row.enabled_bindings}</TableCell>
        <TableCell><div className='flex justify-end gap-1'>
          <Button size='sm' variant='outline' disabled={Boolean(row.pending_action)} aria-label={'管理技能 ' + row.name}
            onClick={event => { trigger.current = event.currentTarget; setSelected(row) }}>管理技能</Button>
          {row.pending_action && <Button size='icon-sm' variant='destructive' disabled={!row.withdraw_approval_id}
            aria-label={'撤消申请 ' + row.name} title='撤消申请' onClick={() => setWithdrawing(row)}><Trash2 /></Button>}
        </div></TableCell>
      </TableRow>)}</TableBody>
    </Table> : <EmptyView text={'当前筛选下暂无' + groupName} />)}
    {withdrawing?.withdraw_approval_id && <WithdrawApprovalConfirmation id={withdrawing.withdraw_approval_id}
      name={withdrawing.name} scope={scope} publication={withdrawing.pending_action === 'publish'}
      close={() => setWithdrawing(undefined)} />}
    {target && <SkillBindingDialog key={target.id} target={target} scope={scope} canWrite={canWrite}
      close={() => setSelected(undefined)} restoreFocus={() => trigger.current?.focus()} />}
  </section>
}

function SkillBindingDialog({ target, scope, canWrite, close, restoreFocus }: {
  target: SkillAgent
  scope: string
  canWrite: boolean
  close: () => void
  restoreFocus: () => void
}) {
  const client = useQueryClient()
  const [filter, setFilter] = useState('all')
  const [visibility, setVisibility] = useState('all')
  const writable = canWrite && target.can_edit
  const team = visibilityGroup(target.visibility) === 'team'
  const skills = useQuery({ queryKey: ['skills', scope, 'all'], queryFn: () => skillsApi.list('all') })
  const bindings = useQuery({
    queryKey: ['skill-agent-bindings', scope, target.id],
    queryFn: () => skillsApi.agentSkills(target.id),
  })
  const mutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => skillsApi.bind(target.id, id, enabled),
    onSuccess: async () => {
      await Promise.all(['skills', 'skill-agents', 'skill-agent-bindings', 'agents', 'approvals'].map(
        key => client.invalidateQueries({ queryKey: [key, scope] }),
      ))
      toast.success('技能状态已更新')
    },
    onError: error => toast.error(error.message),
  })
  const bound = new Map((bindings.data?.items ?? []).map(item => [item.id, item.enabled]))
  const rows = (skills.data?.items ?? []).filter(skill =>
    (!team || skill.visibility === 'team' || bound.has(skill.id)) &&
    (visibility === 'all' || skill.visibility === visibility) &&
    (filter === 'all' || (filter === 'enabled' && bound.get(skill.id) === true) ||
      (filter === 'disabled' && bound.get(skill.id) === false) || (filter === 'unbound' && !bound.has(skill.id))),
  )
  const error = skills.error ?? bindings.error
  const loading = skills.isPending || bindings.isPending

  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className='flex max-h-[85vh] min-w-0 flex-col sm:max-w-2xl'
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }}>
      <DialogHeader>
        <DialogTitle>管理技能</DialogTitle>
        <DialogDescription>{target.name} · {writable ? '切换后立即保存' : '查看技能绑定'}</DialogDescription>
      </DialogHeader>
      <div className='flex shrink-0 flex-wrap items-center gap-2'>
        <TableFilter label='技能可见性' allLabel='全部可见性' options={visibilityOptions} value={visibility} onChange={setVisibility} />
        <TableFilter label='技能绑定状态' allLabel='全部状态' options={{ enabled: '已启用', disabled: '已停用', unbound: '未绑定' }} value={filter} onChange={setFilter} />
        <TableRefresh busy={skills.isFetching || bindings.isFetching} refresh={() => { void skills.refetch(); void bindings.refetch() }} />
      </div>
      {error && <Alert variant='destructive'><AlertDescription>{error.message}</AlertDescription></Alert>}
      {loading && <p role='status' className='text-sm text-muted-foreground'>正在加载技能…</p>}
      {!loading && !error && (rows.length ? <ScrollArea className='min-h-0 flex-auto' viewportClassName='max-h-[55vh]'>
        <Table aria-label='技能绑定列表'>
          <TableHeader><TableRow><TableHead>技能</TableHead><TableHead>可见性</TableHead><TableHead>状态</TableHead><TableHead>启用</TableHead></TableRow></TableHeader>
          <TableBody>{rows.map(skill => {
            const enabled = bound.get(skill.id) === true
            const status = enabled ? '已启用' : bound.has(skill.id) ? '已停用' : '未绑定'
            return <TableRow key={skill.id}>
              <TableCell className='min-w-32 font-medium'>
                {skill.name}
                {skill.description && <p className='max-w-xs truncate text-xs text-muted-foreground' title={skill.description}>{skill.description}</p>}
              </TableCell>
              <TableCell><Badge variant='outline'>{visibilityOptions[skill.visibility]}</Badge></TableCell>
              <TableCell><StatusBadge tone={enabled ? 'success' : 'neutral'}>{status}</StatusBadge></TableCell>
              <TableCell><Switch checked={enabled}
                disabled={!writable || mutation.isPending || (!enabled && team && skill.visibility === 'private')}
                aria-label={(enabled ? '停用 ' : '启用 ') + skill.name}
                onCheckedChange={value => mutation.mutate({ id: skill.id, enabled: value })} /></TableCell>
            </TableRow>
          })}</TableBody>
        </Table>
      </ScrollArea> : <EmptyView text='当前筛选下暂无技能' />)}
      <DialogFooter className='shrink-0'>
        <DialogClose asChild><Button type='button' variant='outline'>关闭</Button></DialogClose>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

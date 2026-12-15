import { WithdrawApprovalConfirmation } from '@/features/approvals/withdraw-confirmation'
import { Trash2 } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { EmptyView } from '@/components/empty-view'
import { StatusBadge } from '@/components/status-badge'
import { formatTableDate } from '@/lib/table-date'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { ScopeBadge } from '@/components/scope-badge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { visibilityGroup, visibilityOptions } from '@/features/agents/list-filters'
import { skillsApi, type SkillAgent } from './api'
import { SkillDetailLink } from './skill-detail-link'

const sourceOptions = { personal: '个人', team: '团队' }

export function AgentSkillGroups({ scope }: { scope: string }) {
  const [group, setGroup] = useState('agents')
  const [visibility, setVisibility] = useState('all')
  const [bindingFilter, setBindingFilter] = useState('all')
  const [selected, setSelected] = useState<SkillAgent>()
  const [withdrawing, setWithdrawing] = useState<SkillAgent>()
  const trigger = useRef<HTMLButtonElement>(null)
  const paging = useServerTablePage([group, visibility, bindingFilter].join(':'))
  const groups = useQuery({
    queryKey: ['skill-agents', scope, group, visibility, bindingFilter, paging.offset, paging.pageSize],
    queryFn: () => skillsApi.agents(bindingFilter, {
      kind: group, ...(visibility !== 'all' ? { source: visibility } : {}),
      offset: String(paging.offset), limit: String(paging.pageSize),
    }),
  })
  const templates = group === 'templates'
  const groupName = templates ? '模板' : '智能体'
  const rows = groups.data?.items ?? []
  const target = groups.data?.items.find(row => row.id === selected?.id) ?? selected

  return <section className='grid gap-3'>
    <Tabs value={group} onValueChange={setGroup}>
      <TabsList aria-label='技能绑定对象'>
        <TabsTrigger value='agents'>智能体</TabsTrigger>
        <TabsTrigger value='templates'>模板</TabsTrigger>
      </TabsList>
    </Tabs>
    <div className='flex flex-wrap items-center gap-2'>
      <TableFilter label='绑定对象来源' allLabel='全部来源' options={visibilityOptions} value={visibility} onChange={setVisibility} />
      <TableFilter label='技能绑定情况' allLabel='全部绑定情况' options={{ enabled: '有绑定', disabled: '无绑定' }} value={bindingFilter} onChange={setBindingFilter} />
      <TableRefresh busy={groups.isFetching} refresh={() => void groups.refetch()} />
    </div>
    {groups.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载{groupName}…</p>}
    {groups.isError && <Alert variant='destructive'><AlertDescription>{groups.error.message}</AlertDescription></Alert>}
    {groups.isSuccess && (rows.length ? <Table aria-label={groupName + '技能分组'}>
      <TableHeader><TableRow>
        <TableHead>名称</TableHead><TableHead>来源</TableHead><TableHead>已绑定技能</TableHead>
        <TableHead className='text-right'>操作</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(row => <TableRow key={row.id}>
        <TableCell className='font-medium'><div className='flex flex-wrap items-center gap-2'>
          {row.name}
          {row.pending_action && <StatusBadge tone='warning'>{row.pending_action === 'publish' ? '待审核' : '待审核删除'}</StatusBadge>}
        </div></TableCell>
        <TableCell><ScopeBadge scope={visibilityGroup(row.visibility)} /></TableCell>
        <TableCell>{row.enabled_bindings}</TableCell>
        <TableCell><div className='flex justify-end gap-1'>
          <Button size='sm' variant='outline' disabled={Boolean(row.pending_action)} aria-label={'查看 ' + row.name + ' 的绑定技能'}
            onClick={event => { trigger.current = event.currentTarget; setSelected(row) }}>查看</Button>
          {row.pending_action && <Button size='icon-sm' variant='destructive' disabled={!row.withdraw_approval_id}
            aria-label={'撤消申请 ' + row.name} title='撤消申请' onClick={() => setWithdrawing(row)}><Trash2 /></Button>}
        </div></TableCell>
      </TableRow>)}</TableBody>
    </Table> : <EmptyView text={'当前筛选下暂无' + groupName} />)}
    <TablePagination {...paging} pageCount={tablePageCount(groups.data?.total, paging.pageSize)} pending={groups.isFetching} />
    {withdrawing?.withdraw_approval_id && <WithdrawApprovalConfirmation id={withdrawing.withdraw_approval_id}
      name={withdrawing.name} scope={scope} publication={withdrawing.pending_action === 'publish'}
      close={() => setWithdrawing(undefined)} />}
    {target && <AgentSkillsDialog key={target.id} target={target} scope={scope}
      close={() => setSelected(undefined)} restoreFocus={() => trigger.current?.focus()} />}
  </section>
}

function AgentSkillsDialog({ target, scope, close, restoreFocus }: {
  target: SkillAgent
  scope: string
  close: () => void
  restoreFocus: () => void
}) {
  const [source, setSource] = useState('all')
  const paging = useServerTablePage(source)
  const bindings = useQuery({
    queryKey: ['skill-agent-bindings', scope, target.id, source, paging.offset, paging.pageSize],
    queryFn: () => skillsApi.agentSkills(target.id, {
      ...(source !== 'all' ? { source } : {}), offset: String(paging.offset), limit: String(paging.pageSize),
    }),
  })
  const rows = bindings.data?.items ?? []

  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className='flex max-h-[85vh] min-w-0 flex-col sm:max-w-2xl'
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }}>
      <DialogHeader>
        <DialogTitle>已绑定技能</DialogTitle>
        <DialogDescription>{target.name}</DialogDescription>
      </DialogHeader>
      <div className='flex shrink-0 flex-wrap items-center gap-2'>
        <TableFilter label='技能来源' allLabel='全部来源' options={sourceOptions} value={source} onChange={setSource} />
        <TableRefresh busy={bindings.isFetching} refresh={() => void bindings.refetch()} />
      </div>
      {bindings.isError && <Alert variant='destructive'><AlertDescription>{bindings.error.message}</AlertDescription></Alert>}
      {bindings.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载技能…</p>}
      {bindings.isSuccess && (rows.length ? <ScrollArea className='min-h-0 flex-auto' viewportClassName='max-h-[55vh]'>
        <Table aria-label='技能绑定列表'>
          <TableHeader><TableRow><TableHead>技能</TableHead><TableHead>来源</TableHead><TableHead>创建时间</TableHead></TableRow></TableHeader>
          <TableBody>{rows.map(skill => (
            <TableRow key={skill.id}>
              <TableCell className='min-w-32 font-medium'>
                <div className='flex items-center gap-2'>
                  <SkillDetailLink scope={scope} skill={skill} />
                  {skill.is_builtin && <Badge variant='outline'>内置</Badge>}
                </div>
                {skill.description && <p className='max-w-xs truncate text-xs text-muted-foreground' title={skill.description}>{skill.description}</p>}
              </TableCell>
              <TableCell><ScopeBadge scope={skill.source === 'team' ? 'team' : 'private'} /></TableCell>
              <TableCell className='whitespace-nowrap'><time dateTime={skill.created_at}>{formatTableDate(skill.created_at)}</time></TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      </ScrollArea> : <EmptyView text='暂无结果' />)}
      <TablePagination {...paging} pageCount={tablePageCount(bindings.data?.total, paging.pageSize)} pending={bindings.isFetching} />
    </DialogContent>
  </Dialog>
}

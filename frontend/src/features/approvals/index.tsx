import { LoadingIndicator } from '@/components/loading-indicator'
import { TableEmptyRow } from '@/components/table-empty-row'
import { TableLoadingRow } from '@/components/table-loading-row'
import { TablePagination, useServerTablePage } from '@/components/table-pagination'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { UserDisplay, type UserIdentity } from '@/components/user-display'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { formatTableDate } from '@/lib/table-date'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { platformRequest } from '@/features/platform/api'

const statuses = { pending: '待审核', approved: '已通过', rejected: '已驳回', withdrawn: '已撤回' }
const actions = { publish: '发布', delete: '删除', unshare: '取消共享' }
const kinds = { agent: '智能体 / 草稿', team: '专家团', knowledge: '知识库' }
const statusTones = { pending: 'warning', approved: 'success', rejected: 'danger', withdrawn: 'neutral' } satisfies Record<keyof typeof statuses, StatusTone>

const effects = {
  publish: '按申请的可见范围发布该资源。',
  delete: '删除该资源。',
  unshare: '将该资源改为个人，撤销平台的访问权限。',
}

type Approval = {
  id: string
  name: string
  kind: keyof typeof kinds
  action: keyof typeof actions
  status: keyof typeof statuses
  applicant: string | null
  reviewer: string | null
  applicant_user?: UserIdentity | null
  reviewer_user?: UserIdentity | null
  note: string | null
  version: number
  created_at: string
  updated_at: string
}
type ApprovalDetail = Approval & { description: string; details: Record<string, string[]> }

export function ApprovalsPage({ scope, canReview }: { scope: string; canReview: boolean }) {
  const client = useQueryClient()
  const [group, setGroup] = useState('pending')
  const [status, setStatus] = useState('all')
  const [kind, setKind] = useState('all')
  const [action, setAction] = useState('all')
  const effectiveStatus = group === 'pending' ? 'pending' : status
  const paging = useServerTablePage()
  const { page, pageSize, offset, onPageChange: setPage } = paging
  const [selected, setSelected] = useState<string>()
  const [note, setNote] = useState('')
  const list = useQuery({
    queryKey: ['approvals', scope, effectiveStatus, kind, action, page, pageSize],
    queryFn: () => {
      const params = new URLSearchParams({ offset: String(offset), limit: String(pageSize) })
      if (effectiveStatus !== 'all') params.set('status', effectiveStatus)
      if (kind !== 'all') params.set('kind', kind)
      if (action !== 'all') params.set('action', action)
      return platformRequest<{ items: Approval[]; has_more: boolean }>('/approvals?' + params)
    },
  })
  const detail = useQuery({
    queryKey: ['approvals', scope, 'detail', selected],
    queryFn: () => platformRequest<ApprovalDetail>('/approvals/' + selected),
    enabled: Boolean(selected),
    staleTime: 0,
  })
  const decision = useMutation({
    mutationFn: (status: 'approved' | 'rejected') => platformRequest('/approvals/' + selected, 'PATCH', {
      status, note, version: detail.data?.version,
    }),
    onSuccess: (_result, status) => {
      setSelected(undefined)
      toast.success(status === 'approved' ? '申请已通过' : '申请已驳回')
      for (const name of ['approvals', 'agents', 'expert-teams', 'skills']) {
        void client.invalidateQueries({ queryKey: name === 'skills' ? ['skills'] : [name, scope] })
      }
    },
    onError: (error) => {
      toast.error(error.message)
      void detail.refetch()
      void list.refetch()
    },
  })
  const error = list.error ?? detail.error
  useEffect(() => { if (error) toast.error(error.message) }, [error])

  return <section className='flex min-w-0 flex-col gap-4'>
    <div className='flex flex-wrap items-center justify-between gap-3'>
      <Tabs value={group} onValueChange={(value) => { setPage(0); setGroup(value) }}>
        <TabsList aria-label='审批状态'>
          <TabsTrigger value='pending'>待审核</TabsTrigger>
          <TabsTrigger value='all'>全部记录</TabsTrigger>
        </TabsList>
      </Tabs>
    </div>
    <div className='flex flex-wrap items-center gap-2'>
      {group === 'all' && <TableFilter label='审批状态' allLabel='全部状态' options={statuses} value={status}
        onChange={value => { setPage(0); setStatus(value) }} />}
      <TableFilter label='申请对象' allLabel='全部对象' options={kinds} value={kind}
        onChange={value => { setPage(0); setKind(value) }} />
      <TableFilter label='申请操作' allLabel='全部操作' options={actions} value={action}
        onChange={value => { setPage(0); setAction(value) }} />
      <TableRefresh busy={list.isFetching} refresh={() => void list.refetch()} />
    </div>
    {!list.isError && (
      <Table aria-label='审批记录'>
        <TableHeader><TableRow>
          <TableHead>申请事项</TableHead><TableHead>申请人</TableHead><TableHead>状态</TableHead>
          <TableHead>申请时间</TableHead><TableHead>最后更新</TableHead><TableHead className='text-right'>操作</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {list.isPending && <TableLoadingRow columns={6} label='正在加载审批记录' />}
          {list.isSuccess && !list.data.items.length && <TableEmptyRow columns={6} />}
          {list.data?.items.map((row) => <TableRow key={row.id}>
          <TableCell><span className='font-medium'>{row.name}</span><div className='text-xs text-muted-foreground'>{kinds[row.kind]} · {actions[row.action]}</div></TableCell>
          <TableCell><UserDisplay user={row.applicant_user} fallbackUsername={row.applicant} /></TableCell>
          <TableCell><StatusBadge tone={statusTones[row.status]}>{statuses[row.status]}</StatusBadge></TableCell>
          <TableCell className='whitespace-nowrap'><time dateTime={row.created_at}>{formatTableDate(row.created_at)}</time></TableCell>
          <TableCell className='whitespace-nowrap'><time dateTime={row.updated_at}>{formatTableDate(row.updated_at)}</time></TableCell>
          <TableCell className='text-right'>
            <Button size='sm' variant='outline' onClick={() => { setNote(''); setSelected(row.id) }}>
              {canReview && row.status === 'pending' ? '审核' : '查看'}
            </Button>
          </TableCell>
        </TableRow>)}</TableBody>
      </Table>
    )}
    <TablePagination {...paging} hasNext={!!list.data?.has_more} pending={list.isFetching} />
    {selected && <Sheet open onOpenChange={(open) => { if (!open && !decision.isPending) setSelected(undefined) }}>
      <SheetContent side='right' className='gap-0 sm:max-w-lg' showCloseButton={!decision.isPending}>
        <SheetHeader className='shrink-0 border-b'>
          <SheetTitle>{detail.data?.name ?? '审批详情'}</SheetTitle>
          <SheetDescription>{detail.data ? kinds[detail.data.kind] + ' · ' + actions[detail.data.action] : '查看申请和审核结果'}</SheetDescription>
        </SheetHeader>
        {detail.isPending && <LoadingIndicator label='正在加载申请' />}
        {detail.isError && <div className='p-4'><Button variant='outline' onClick={() => void detail.refetch()}>重新加载</Button></div>}
        {detail.data && <ScrollArea className='min-h-0 flex-1 px-2 py-2' viewportClassName='p-2'>
          <div className='grid gap-4'>
            <dl className='grid grid-cols-[auto_1fr] items-start gap-x-4 gap-y-3 break-words text-sm'>
              <dt className='text-muted-foreground'>申请人</dt><dd><UserDisplay user={detail.data.applicant_user} fallbackUsername={detail.data.applicant} /></dd>
              <dt className='text-muted-foreground'>状态</dt><dd><StatusBadge tone={statusTones[detail.data.status]}>{statuses[detail.data.status]}</StatusBadge></dd>
              <dt className='text-muted-foreground'>申请时间</dt><dd><time dateTime={detail.data.created_at}>{formatTableDate(detail.data.created_at)}</time></dd>
              {(detail.data.reviewer_user || detail.data.reviewer) && <><dt className='text-muted-foreground'>审核人</dt><dd><UserDisplay user={detail.data.reviewer_user} fallbackUsername={detail.data.reviewer} /></dd></>}
              {detail.data.note && <><dt className='text-muted-foreground'>审核意见</dt><dd className='min-w-0 whitespace-pre-wrap'>{detail.data.note}</dd></>}
            </dl>
            {detail.data.status === 'pending' && <Card className='gap-3 py-4'>
              <CardHeader><CardTitle className='text-sm'>申请内容</CardTitle></CardHeader>
              <CardContent className='grid gap-3 text-sm'>
                <p><span className='font-medium'>通过后</span> {effects[detail.data.action]}</p>
                {detail.data.description && <p className='whitespace-pre-wrap break-words text-muted-foreground'>{detail.data.description}</p>}
                <dl className='grid grid-cols-[auto_1fr] gap-x-4 gap-y-2'>
                  {Object.entries(detail.data.details).filter(([, values]) => values.length > 0).map(([label, values]) => (
                    <div key={label} className='contents'>
                      <dt className='text-muted-foreground'>{label}</dt>
                      <dd className='min-w-0 break-words'>{values.join('、')}</dd>
                    </div>
                  ))}
                </dl>
              </CardContent>
            </Card>}
            {canReview && detail.data.status === 'pending' && <Field className='gap-2'>
              <FieldLabel htmlFor='approval-note'>审核意见（选填）</FieldLabel>
              <Textarea id='approval-note' maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} disabled={decision.isPending} />
            </Field>}
          </div>
        </ScrollArea>}
        {canReview && detail.data?.status === 'pending' && <SheetFooter className='shrink-0 flex-row justify-end border-t'>
          <Button variant='outline' disabled={decision.isPending || detail.isFetching} onClick={() => decision.mutate('rejected')}>驳回</Button>
          <Button disabled={decision.isPending || detail.isFetching} onClick={() => decision.mutate('approved')}>通过</Button>
        </SheetFooter>}
      </SheetContent>
    </Sheet>}
  </section>
}

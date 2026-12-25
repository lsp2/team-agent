import { TableEmptyRow } from '@/components/table-empty-row'
import { TableLoadingRow } from '@/components/table-loading-row'
import { TablePagination, TABLE_PAGE_SIZE } from '@/components/table-pagination'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { UserDisplay, type UserIdentity } from '@/components/user-display'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { CalendarIcon } from 'lucide-react'
import { Fragment, useState } from 'react'
import type { DateRange } from 'react-day-picker'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { governanceRequest as request, roleLabel } from '@/features/identity/governance'
import { formatTableDate } from '@/lib/table-date'

const path = '/api/v1/governance/audit'
const columns = ['时间', '类型', '操作域', '执行人', '详情']
const auditKey = ['governance', 'audit'] as const
const kinds = { 新增: '新增', 变更: '变更', 删除: '删除' }
const kindVariants = { 新增: 'outline', 变更: 'secondary', 删除: 'destructive' } as const
const knownKeys = ['permissions', 'added', 'removed', 'from', 'to', 'role', 'enabled']

type Changes = {
  permissions?: string[]
  added?: string[]
  removed?: string[]
  role?: string
  from?: string
  to?: string
  enabled?: boolean
}
type AuditEntry = {
  id: string
  created_at: string
  action: string
  kind: keyof typeof kindVariants
  target_type: string
  target_id: string
  target_name: string
  actor: UserIdentity & { id: string }
  changes: Changes
  domains: string[]
}
type ActionItem = { code: string; label: string; domain: string }
type AuditPage = {
  items: AuditEntry[]
  next_cursor: string | null
  permissions: Record<string, string>
  actions: ActionItem[]
  domains: string[]
}

function targetLabel(entry: AuditEntry) {
  if (entry.target_type === 'role') return '角色 ' + roleLabel(entry.target_name)
  if (entry.target_type === 'user') return '用户 ' + entry.target_name
  return entry.target_name
}

const twoDigits = (value: number) => String(value).padStart(2, '0')

function day(date: Date) {
  return [String(date.getFullYear()).padStart(4, '0'), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join('/')
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function endOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999)
}

export function AuditPage({ sessionClient }: { sessionClient: QueryClient }) {
  const [kind, setKind] = useState('all')
  const [domain, setDomain] = useState('all')
  const [range, setRange] = useState<DateRange>()
  const [pageSize, setPageSize] = useState<number>(TABLE_PAGE_SIZE)
  const [cursors, setCursors] = useState([''])
  const cursor = cursors[cursors.length - 1]
  const start = range?.from ? startOfDay(range.from).toISOString() : ''
  const end = range?.from ? endOfDay(range.to ?? range.from).toISOString() : ''
  const audit = useQuery({
    queryKey: [...auditKey, cursor, kind, domain, start, end, pageSize],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ limit: String(pageSize) })
      if (cursor) params.set('before', cursor)
      if (kind !== 'all') params.set('kind', kind)
      if (domain !== 'all') params.set('domain', domain)
      if (start) params.set('start', start)
      if (end) params.set('end', end)
      return request<AuditPage>(sessionClient, path + '?' + params, { signal })
    },
  })
  const entries = audit.data?.items ?? []
  const labels = audit.data?.permissions ?? {}
  const actionLabels = Object.fromEntries((audit.data?.actions ?? []).map((item) => [item.code, item.label]))
  const domainOptions = Object.fromEntries((audit.data?.domains ?? []).map((item) => [item, item]))
  const failure = audit.error

  function changePage(next?: string) {
    setCursors((history) => next ? [...history, next] : history.slice(0, -1))
  }

  function changeFilter(apply: () => void) {
    apply()
    setCursors([''])
  }

  return (
    <section className='flex min-w-0 flex-col gap-4' aria-label='日志审计'>
      <div className='flex flex-wrap items-center gap-2'>
        <TableFilter label='变更类型' allLabel='全部类型' options={kinds} value={kind}
          onChange={value => changeFilter(() => setKind(value))} />
        <TableFilter label='操作域' allLabel='全部操作域' options={domainOptions} value={domain}
          onChange={value => changeFilter(() => setDomain(value))} />
        <DateRangeFilter value={range} onChange={value => changeFilter(() => setRange(value))} />
        <TableRefresh busy={audit.isFetching} refresh={() => void audit.refetch()} />
      </div>

      {failure && <Alert variant='destructive' role='alert'><AlertDescription>{failure.message}</AlertDescription></Alert>}
      {(!failure || entries.length > 0) && (
        <Table aria-label='日志审计'>
          <TableHeader><TableRow>
            {columns.map((column) => <TableHead key={column}>{column}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>
            {audit.isPending && <TableLoadingRow columns={columns.length} label='正在加载审计记录' />}
            {audit.isSuccess && !entries.length && <TableEmptyRow columns={columns.length} />}
            {entries.map((entry) => (
            <TableRow key={entry.id}>
              <TableCell className='whitespace-nowrap'>{formatTableDate(entry.created_at)}</TableCell>
              <TableCell>
                <Badge variant={kindVariants[entry.kind] ?? 'outline'}>{entry.kind}</Badge>
              </TableCell>
              <TableCell>
                {entry.domains.length
                  ? <span className='flex flex-wrap gap-1'>
                    {entry.domains.map((item) => <Badge key={item} variant='outline'>{item}</Badge>)}
                  </span>
                  : <span className='text-muted-foreground'>—</span>}
              </TableCell>
              <TableCell>
                <UserDisplay user={entry.actor} roleTitle='操作时角色' />
              </TableCell>
              <TableCell>
                <HoverCard openDelay={200} closeDelay={100}>
                  <HoverCardTrigger asChild>
                    <button type='button' className='text-start underline decoration-dotted underline-offset-4'>
                      {actionLabels[entry.action] ?? entry.action}
                    </button>
                  </HoverCardTrigger>
                  <HoverCardContent align='start' className='w-80'>
                    <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-2'>
                      <dt className='text-muted-foreground'>操作</dt><dd>{actionLabels[entry.action] ?? entry.action}</dd>
                      <dt className='text-muted-foreground'>类型</dt><dd>{entry.kind}</dd>
                      <dt className='text-muted-foreground'>对象</dt><dd className='break-all'>{targetLabel(entry)}</dd>
                      <dt className='text-muted-foreground'>变更内容</dt>
                      <dd><ChangeSummary entry={entry} labels={labels} /></dd>
                    </dl>
                  </HoverCardContent>
                </HoverCard>
              </TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      )}
      <TablePagination page={cursors.length - 1} pageSize={pageSize}
        onPageSizeChange={(size) => { setPageSize(size); setCursors(['']) }} hasNext={!!audit.data?.next_cursor} pending={audit.isFetching}
        onPageChange={page => page < cursors.length - 1 ? changePage() : changePage(audit.data?.next_cursor ?? undefined)} />
    </section>
  )
}

function DateRangeFilter({ value, onChange }: { value?: DateRange; onChange: (value?: DateRange) => void }) {
  const [open, setOpen] = useState(false)
  const label = !value?.from ? '全部时间'
    : value.to && day(value.to) !== day(value.from) ? day(value.from) + ' – ' + day(value.to) : day(value.from)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type='button' variant='outline' size='sm'>
          <CalendarIcon aria-hidden='true' />{label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align='start' className='w-auto p-0'>
        <Calendar mode='range' numberOfMonths={2} selected={value} autoFocus
          onSelect={(next) => { onChange(next); if (next?.from && next?.to) setOpen(false) }} />
        <div className='flex items-center justify-between gap-2 border-t p-2'>
          <span className='px-1 text-xs text-muted-foreground'>按执行时间筛选</span>
          <Button type='button' variant='ghost' size='sm' disabled={!value?.from}
            onClick={() => { onChange(undefined); setOpen(false) }}>清除</Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function PermissionBadges({ items, labels, prefix }: {
  items: string[]
  labels: Record<string, string>
  prefix?: string
}) {
  return <span className='flex flex-wrap gap-1'>
    {items.map((item) => (
      <Badge key={item} variant='outline'>{prefix}{labels[item] ?? item}</Badge>
    ))}
  </span>
}

function changeValue(value: unknown) {
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) return value.join('、')
  if (value === null || value === undefined) return '—'
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function ChangeSummary({ entry, labels }: { entry: AuditEntry; labels: Record<string, string> }) {
  const changes = entry.changes
  if (changes.added || changes.removed) {
    const added = changes.added ?? []
    const removed = changes.removed ?? []
    if (!added.length && !removed.length) return <span className='text-muted-foreground'>权限无变化</span>
    return <span className='flex flex-col gap-1'>
      {added.length > 0 && <PermissionBadges items={added} labels={labels} prefix='+' />}
      {removed.length > 0 && <PermissionBadges items={removed} labels={labels} prefix='-' />}
    </span>
  }
  if (changes.permissions) {
    if (!changes.permissions.length) return <span className='text-muted-foreground'>未授予权限</span>
    return <PermissionBadges items={changes.permissions} labels={labels} />
  }
  if (changes.from && changes.to) return <span>{roleLabel(changes.from)} → {roleLabel(changes.to)}</span>
  if (changes.role) {
    return <span>{entry.action === 'user.delete' ? '原角色 ' : '分配角色 '}{roleLabel(changes.role)}</span>
  }
  if (typeof changes.enabled === 'boolean') return <span>{changes.enabled ? '已启用' : '已停用'}</span>
  const rows = Object.entries(changes).filter(([key]) => !knownKeys.includes(key))
  if (!rows.length) return <span className='text-muted-foreground'>—</span>
  return <dl className='grid grid-cols-[auto_1fr] gap-x-2 gap-y-1'>
    {rows.map(([key, value]) => (
      <Fragment key={key}>
        <dt className='text-muted-foreground'>{key}</dt>
        <dd className='break-all'>{changeValue(value)}</dd>
      </Fragment>
    ))}
  </dl>
}

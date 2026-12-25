import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Inbox, Plus, Settings2 } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { ResourceCreator } from '@/components/username-avatar'
import { formatTableDate } from '@/lib/table-date'
import { TableRefresh } from '@/components/table-filter'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { LoadingIndicator } from '@/components/loading-indicator'
import { collaborationApi, type Board, type BoardLane } from '@/features/collaboration/api'
import { CollaborationEditor } from '@/features/collaboration/editor'

const BoardDetail = lazy(() => import('@/features/collaboration/detail').then(({ BoardDetail }) => ({ default: BoardDetail })))

const lanes: { id: BoardLane; label: string }[] = [
  { id: 'triage', label: '待分解' },
  { id: 'queued', label: '待执行' },
  { id: 'running', label: '执行中' },
  { id: 'completed', label: '已完成' },
]
const statuses: Record<Board['state'], { label: string; tone: StatusTone }> = {
  draft: { label: '待分解', tone: 'neutral' },
  queued: { label: '排队中', tone: 'warning' },
  running: { label: '执行中', tone: 'info' },
  waiting: { label: '待推进', tone: 'neutral' },
  paused: { label: '已暂停', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '执行失败', tone: 'danger' },
}

function active(board: Board) {
  return board.busy || board.state === 'queued' || board.state === 'running'
}

function statusFor(board: Board): { label: string; tone: StatusTone } {
  if (board.phase === 'triage' && board.state === 'queued') return { label: '等待分解', tone: 'warning' }
  if (board.phase === 'triage' && board.state === 'running') return { label: '分解中', tone: 'info' }
  if (board.state === 'failed' && board.steps.length === 0) return { label: '分解失败', tone: 'danger' }
  return statuses[board.state]
}

type Props = { scope: string; canWrite: boolean }

export function OperationsPage({ scope, canWrite }: Props) {
  const client = useQueryClient()
  const key = ['collaboration', scope, 'boards']
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [visible, setVisible] = useState(() => lanes.map((lane) => lane.id))
  const visibleLanes = lanes.filter((lane) => visible.includes(lane.id))
  const laneIds = visibleLanes.map((lane) => lane.id)
  const hasVisibleLanes = laneIds.length > 0

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [search])
  const [editor, setEditor] = useState<'new' | Board | null>(null)
  const [detail, setDetail] = useState<Board | null>(null)
  const [confirm, setConfirm] = useState<Board | null>(null)
  const boards = useInfiniteQuery({
    queryKey: [...key, query, laneIds],
    queryFn: ({ pageParam }) => collaborationApi.list(pageParam, query, laneIds),
    enabled: hasVisibleLanes,
    initialPageParam: 0,
    getNextPageParam: (page) => page.next_offset ?? undefined,
    refetchInterval: (query) => hasVisibleLanes && query.state.data?.pages[0]?.has_active ? 3000 : false,
  })
  const rows = [...new Map(boards.data?.pages.flatMap((page) => page.items.map((board) => [board.id, board] as const))).values()]
  const refresh = () => client.invalidateQueries({ queryKey: key }, { cancelRefetch: false })
  const deletion = useMutation({
    mutationFn: collaborationApi.remove,
    onSuccess: (_result, board) => {
      setConfirm(null)
      setDetail((current) => current?.id === board.id ? null : current)
      toast.success('协作任务已删除')
      void refresh()
    },
    onError: (error: Error) => {
      toast.error(error.message)
      void refresh()
    },
  })
  const removal = rows.find((row) => row.id === confirm?.id && row.version > confirm.version) ?? confirm

  return (
    <section aria-label='协作任务' className='flex w-full min-w-0 flex-col gap-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <Input type='search' size={20} maxLength={128} value={search} onChange={(event) => setSearch(event.target.value)}
          className='h-8 w-52 max-w-full' aria-label='搜索任务名称' placeholder='搜索任务名称' />
        {hasVisibleLanes && <TableRefresh busy={boards.isFetching} refresh={() => void boards.refetch({ cancelRefetch: false })} />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type='button' size='icon-sm' variant='outline' aria-label='调整分区' title='调整分区'>
              <Settings2 aria-hidden='true' />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='start'>
            <DropdownMenuLabel>显示分区</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {lanes.map(({ id, label }) => <DropdownMenuCheckboxItem key={id} checked={visible.includes(id)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) => setVisible((current) => checked ? [...current, id] : current.filter((item) => item !== id))}>
              {label}
            </DropdownMenuCheckboxItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
        {canWrite && <Button className='ms-auto' onClick={() => setEditor('new')}><Plus aria-hidden='true' />新建协作任务</Button>}
      </div>
      {!hasVisibleLanes && <Empty><EmptyHeader><EmptyTitle>请在分区设置中选择要显示的分区</EmptyTitle></EmptyHeader></Empty>}
      {hasVisibleLanes && boards.isError && <Alert variant='destructive'><AlertDescription>{boards.error.message}</AlertDescription></Alert>}
      {hasVisibleLanes && !boards.isError && (
        <div className='grid grid-flow-col auto-cols-[minmax(14rem,1fr)] divide-x divide-border/70 overflow-x-auto'>
          {visibleLanes.map(({ id, label }) => {
            const items = rows.filter((board) => board.lane === id)
            return <div key={id} role='group' aria-label={label}
              className='flex min-w-0 flex-col gap-3 bg-background p-3'>
              <div className='flex items-center justify-between gap-2 px-1'>
                <h2 className='text-sm font-semibold'>{label}</h2>
                {!boards.isPending && <Badge variant='secondary'>{items.length}</Badge>}
              </div>
              {boards.isPending ? null : items.length === 0 ? <Empty role='status' aria-label='暂无结果'><EmptyHeader><EmptyMedia><Inbox className='size-8 text-muted-foreground' aria-hidden='true' /></EmptyMedia></EmptyHeader></Empty> :
                items.map((board) => {
                  const config = board.definition
                  const state = statusFor(board)
                  const completed = board.steps.filter((step) => step.state === 'completed').length
                  const running = board.steps.filter((step) => step.state === 'running').length
                  const titleId = 'collaboration-title-' + board.id
                  return <Card key={board.id} className='relative transition-shadow hover:shadow-surface-hover motion-reduce:transition-none'>
                    <button type='button' aria-labelledby={titleId} aria-haspopup='dialog'
                      className='absolute inset-0 cursor-pointer rounded-[inherit]' onClick={() => setDetail(board)} />
                    <CardHeader>
                      <div className='flex items-start justify-between gap-2'>
                        <CardTitle id={titleId} className='min-w-0 break-words'>{config.name}</CardTitle>
                        <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                      </div>
                      <CardDescription className='line-clamp-2 break-words'>{config.goal}</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm'>
                        <dt className='text-muted-foreground'>进度</dt>
                        <dd className='tabular-nums'>{board.steps.length ? completed + '/' + board.steps.length + ' 已完成' : '尚无步骤'}
                          {running > 0 && ' · ' + running + ' 执行中'}</dd>
                        <dt className='self-center text-muted-foreground'>创建者</dt>
                        <dd className='min-w-0'><ResourceCreator user={board.creator} username={board.creator_username} /></dd>
                        <dt className='text-muted-foreground'>开始时间</dt>
                        <dd className='tabular-nums'>{board.started_at ? <time dateTime={board.started_at}>
                          {formatTableDate(board.started_at)}
                        </time> : '—'}</dd>
                        <dt className='text-muted-foreground'>调度</dt>
                        <dd>{config.auto_dispatch ? '自动' : '手动'} · 并发 {config.max_parallel}</dd>
                      </dl>
                      {board.error && <p className='mt-2 line-clamp-2 break-words text-sm text-destructive' title={board.error}>{board.error}</p>}
                    </CardContent>
                  </Card>
                })}
            </div>
          })}
        </div>
      )}
      {hasVisibleLanes && boards.isPending && <LoadingIndicator label='正在加载协作任务' />}
      {hasVisibleLanes && boards.hasNextPage && (
        <Button variant='outline' className='self-center' disabled={boards.isFetching} onClick={() => void boards.fetchNextPage({ cancelRefetch: false })}>加载更多</Button>
      )}
      {editor && <CollaborationEditor key={editor === 'new' ? editor : editor.id} scope={scope}
        board={editor === 'new' ? undefined : rows.find((row) => row.id === editor.id && row.version > editor.version) ?? editor}
        close={() => setEditor(null)}
        onSaved={(next) => {
          if (editor !== 'new') {
            client.setQueryData(['collaboration', scope, 'detail', next.id], next)
            setDetail(next)
          }
          setEditor(null)
          void refresh()
        }} />}
      {detail && !editor && !confirm && <Suspense><BoardDetail key={detail.id} scope={scope} board={rows.find((row) => row.id === detail.id && row.version >= detail.version) ?? detail}
        canWrite={canWrite} onConfigure={setEditor} onDelete={setConfirm} onChanged={() => { void refresh() }} close={() => setDetail(null)} /></Suspense>}
      <AlertDialog open={confirm !== null} onOpenChange={(open) => { if (!open && !deletion.isPending) setConfirm(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除协作任务</AlertDialogTitle>
            <AlertDialogDescription>将删除「{removal?.definition.name}」的配置和执行记录。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletion.isPending}>取消</AlertDialogCancel>
            <AlertDialogAction disabled={deletion.isPending || !removal || active(removal)} onClick={(event) => {
              event.preventDefault()
              if (removal && !active(removal)) deletion.mutate(removal)
            }}>删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

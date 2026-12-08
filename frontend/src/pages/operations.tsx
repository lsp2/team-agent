import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Ellipsis, Plus } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { toast } from 'sonner'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { TableRefresh } from '@/components/table-filter'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { collaborationApi, type Action, type Board } from '@/features/collaboration/api'
import { CollaborationEditor } from '@/features/collaboration/editor'

const BoardDetail = lazy(() => import('@/features/collaboration/detail').then(({ BoardDetail }) => ({ default: BoardDetail })))

const lanes = ['待分解', '待执行', '执行中', '已完成'] as const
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

function laneFor(board: Board): typeof lanes[number] {
  if (board.state === 'completed') return '已完成'
  if (board.state === 'running') return '执行中'
  if (board.state === 'queued' || board.steps.length) return '待执行'
  return '待分解'
}

type Props = { scope: string; canWrite: boolean }

export function OperationsPage({ scope, canWrite }: Props) {
  const client = useQueryClient()
  const key = ['collaboration', scope, 'boards']
  const [editor, setEditor] = useState<'new' | Board | null>(null)
  const [reopening, setReopening] = useState(false)
  const [detail, setDetail] = useState<Board | null>(null)
  const [confirm, setConfirm] = useState<Board | null>(null)
  const boards = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => collaborationApi.list(pageParam),
    initialPageParam: 0,
    getNextPageParam: (page) => page.next_offset ?? undefined,
    refetchInterval: (query) => query.state.data?.pages.some((page) => page.items.some(active)) ? 3000 : false,
  })
  const rows = [...new Map(boards.data?.pages.flatMap((page) => page.items.map((board) => [board.id, board] as const))).values()]
  const closeEditor = () => { setEditor(null); setReopening(false) }
  const refresh = () => client.invalidateQueries({ queryKey: key }, { cancelRefetch: false })
  const mutation = useMutation({
    mutationFn: async ({ board, action }: { board: Board; action: Action | 'delete' }) => {
      if (action === 'delete') await collaborationApi.remove(board)
      else await collaborationApi.act(board, action)
    },
    onSuccess: (_result, { board, action }) => {
      setConfirm(null)
      toast.success(action === 'delete' ? '协作任务已删除' : action === 'pause' ? '已暂停调度' :
        action === 'resume' ? '已恢复调度' : '协作任务已加入队列')
      void client.invalidateQueries({ queryKey: ['collaboration', scope, 'detail', board.id] })
      void refresh()
    },
    onError: (error: Error) => toast.error(error.message),
  })

  return (
    <section aria-label='任务看板' className='flex w-full min-w-0 flex-col gap-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <TableRefresh busy={boards.isFetching} refresh={() => void boards.refetch({ cancelRefetch: false })} />
        {canWrite && <Button className='ms-auto' onClick={() => setEditor('new')}><Plus aria-hidden='true' />新建协作任务</Button>}
      </div>
      {boards.isPending && <Skeleton className='h-40 w-full' aria-label='正在加载任务' />}
      {boards.isError && <Alert variant='destructive'><AlertDescription>{boards.error.message}</AlertDescription></Alert>}
      {boards.isSuccess && (
        <div className='grid grid-cols-[repeat(4,minmax(14rem,1fr))] gap-4 overflow-x-auto'>
          {lanes.map((lane) => {
            const items = rows.filter((board) => laneFor(board) === lane)
            return <div key={lane} role='group' aria-label={lane}
              className='flex min-w-0 flex-col gap-3 rounded-xl bg-muted/60 p-3'>
              <div className='flex items-center justify-between gap-2 px-1'>
                <h2 className='text-sm font-semibold'>{lane}</h2>
                <Badge variant='secondary'>{items.length}</Badge>
              </div>
              {items.length === 0 ? <Empty><EmptyHeader><EmptyTitle>暂无结果</EmptyTitle></EmptyHeader></Empty> :
                items.map((board) => {
                  const config = board.definition
                  const state = statuses[board.state]
                  const canStart = canWrite && !active(board) && board.state !== 'completed' && board.state !== 'paused'
                  const canAdvance = canStart && board.steps.some((step) =>
                    (step.state === 'pending' || step.state === 'failed') &&
                    (step.parent === null || board.steps[step.parent]?.state === 'completed'))
                  const canPlan = canStart && board.steps.length === 0
                  const canPause = canWrite && ['queued', 'running', 'waiting'].includes(board.state)
                  const canResume = canWrite && board.state === 'paused'
                  const canRemove = canWrite && !active(board)
                  const completed = board.steps.filter((step) => step.state === 'completed').length
                  const running = board.steps.filter((step) => step.state === 'running').length
                  const act = (action: Action) => mutation.mutate({ board, action })
                  return <Card key={board.id}>
                    <CardHeader>
                      <div className='flex items-start justify-between gap-2'>
                        <CardTitle className='min-w-0 break-words'>{config.name}</CardTitle>
                        <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                      </div>
                      <CardDescription className='line-clamp-2 break-words'>{config.goal}</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm'>
                        <dt className='text-muted-foreground'>进度</dt>
                        <dd className='tabular-nums'>{board.steps.length ? completed + '/' + board.steps.length + ' 已完成' : '尚无步骤'}
                          {running > 0 && ' · ' + running + ' 执行中'}</dd>
                        <dt className='text-muted-foreground'>调度</dt>
                        <dd>{config.auto_dispatch ? '自动' : '手动'} · 并发 {config.max_parallel}</dd>
                      </dl>
                      {board.error && <p className='mt-2 line-clamp-2 break-words text-sm text-destructive' title={board.error}>{board.error}</p>}
                    </CardContent>
                    <CardFooter>
                      <div className='flex w-full items-center justify-between gap-2'>
                        <Button type='button' size='sm' variant='outline' onClick={() => setDetail(board)}>详情</Button>
                        {(canPlan || canAdvance || canPause || canResume || canRemove) &&
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button type='button' variant='outline' size='icon-sm' aria-label={config.name + '的更多操作'}
                                disabled={mutation.isPending}><Ellipsis aria-hidden='true' /></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align='end'>
                              {canPlan && <>
                                <DropdownMenuItem onSelect={() => act('triage')}>分解任务</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => act('run')}>直接执行</DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => setEditor(board)}>配置</DropdownMenuItem>
                              </>}
                              {canAdvance && <DropdownMenuItem onSelect={() => act('advance')}>推进任务</DropdownMenuItem>}
                              {canPause && <DropdownMenuItem onSelect={() => act('pause')}>暂停调度</DropdownMenuItem>}
                              {canResume && <DropdownMenuItem onSelect={() => act('resume')}>继续调度</DropdownMenuItem>}
                              {canRemove && <DropdownMenuItem variant='destructive' onSelect={() => setConfirm(board)}>删除</DropdownMenuItem>}
                            </DropdownMenuContent>
                          </DropdownMenu>}
                      </div>
                    </CardFooter>
                  </Card>
                })}
            </div>
          })}
        </div>
      )}
      {boards.hasNextPage && (
        <Button variant='outline' className='self-center' disabled={boards.isFetching} onClick={() => void boards.fetchNextPage({ cancelRefetch: false })}>加载更多</Button>
      )}
      {editor && <CollaborationEditor key={editor === 'new' ? editor : editor.id} scope={scope}
        board={editor === 'new' ? undefined : rows.find((row) => row.id === editor.id && row.version > editor.version) ?? editor}
        restart={reopening} close={() => { if (reopening && editor !== 'new') setDetail(editor); closeEditor() }}
        onSaved={(next) => {
          if (reopening) setDetail(next)
          closeEditor()
          void refresh()
        }} />}
      {detail && <Suspense><BoardDetail key={detail.id} scope={scope} board={rows.find((row) => row.id === detail.id && row.version >= detail.version) ?? detail}
        canWrite={canWrite} onRestart={(board) => {
          setDetail(null)
          setReopening(true)
          setEditor(board)
        }} onChanged={() => { void refresh() }} close={() => setDetail(null)} /></Suspense>}
      <AlertDialog open={confirm !== null} onOpenChange={(open) => { if (!open && !mutation.isPending) setConfirm(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除协作任务</AlertDialogTitle>
            <AlertDialogDescription>将删除「{confirm?.definition.name}」的配置和执行记录。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutation.isPending}>取消</AlertDialogCancel>
            <AlertDialogAction disabled={mutation.isPending} onClick={(event) => {
              event.preventDefault()
              if (confirm) mutation.mutate({ board: confirm, action: 'delete' })
            }}>删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

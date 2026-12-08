import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { TableRefresh } from '@/components/table-filter'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { collaborationApi, type Action, type Board } from '@/features/collaboration/api'
import { CollaborationEditor } from '@/features/collaboration/editor'

const lanes = ['待分解', '待执行', '执行中', '已完成'] as const
const statuses: Record<Board['state'], { label: string; tone: StatusTone }> = {
  draft: { label: '待分解', tone: 'neutral' },
  queued: { label: '排队中', tone: 'warning' },
  running: { label: '执行中', tone: 'info' },
  waiting: { label: '待推进', tone: 'neutral' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '执行失败', tone: 'danger' },
}

function active(board: Board) {
  return board.state === 'queued' || board.state === 'running'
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
  const refresh = () => client.invalidateQueries({ queryKey: key }, { cancelRefetch: false })
  const mutation = useMutation({
    mutationFn: async ({ board, action }: { board: Board; action: Action | 'delete' }) => {
      if (action === 'delete') await collaborationApi.remove(board)
      else await collaborationApi.act(board, action)
    },
    onSuccess: (_result, { board, action }) => {
      setConfirm(null)
      toast.success(action === 'delete' ? '协作任务已删除' : '协作任务已加入队列')
      void client.invalidateQueries({ queryKey: ['collaboration', scope, 'detail', board.id] })
      void refresh()
    },
    onError: (error: Error) => toast.error(error.message),
  })

  return (
    <section aria-label='任务看板' className='flex min-w-0 flex-col gap-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <TableRefresh busy={boards.isFetching} refresh={() => void boards.refetch({ cancelRefetch: false })} />
        {canWrite && <Button className='ms-auto' onClick={() => setEditor('new')}><Plus aria-hidden='true' />新建协作任务</Button>}
      </div>
      {boards.isPending && <Skeleton className='h-40 w-full' aria-label='正在加载任务' />}
      {boards.isError && <Alert variant='destructive'><AlertDescription>{boards.error.message}</AlertDescription></Alert>}
      {boards.isSuccess && (
        <div className='grid items-start gap-4 sm:grid-cols-2 xl:grid-cols-4'>
          {lanes.map((lane) => {
            const items = rows.filter((board) => laneFor(board) === lane)
            return <section key={lane} aria-label={lane} className='flex min-w-0 flex-col gap-3'>
              <h2 className='font-semibold'>{lane} <span className='font-normal text-muted-foreground'>{items.length}</span></h2>
              {items.length === 0 && <Empty><EmptyHeader><EmptyTitle>暂无结果</EmptyTitle></EmptyHeader></Empty>}
              {items.map((board) => {
                const config = board.definition
                const state = statuses[board.state]
                const canStart = canWrite && !active(board) && board.state !== 'completed'
                return (
                  <Card key={board.id}>
                    <CardHeader>
                      <CardTitle>{config.name}</CardTitle>
                      <CardDescription>{config.team_name ?? Object.values(config.member_names).join('、')}</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <div className='flex flex-col gap-2'>
                        <div><StatusBadge tone={state.tone}>{state.label}</StatusBadge></div>
                        <p className='line-clamp-2 break-words'>{config.goal}</p>
                        <p className='text-sm text-muted-foreground'>并发上限 {config.max_parallel} · {config.auto_dispatch ? '自动调度' : '手动调度'}
                          {board.steps.length > 0 && ' · 已完成 ' + board.steps.filter((step) => step.state === 'completed').length + '/' + board.steps.length}
                        </p>
                        {board.error && <Alert variant='destructive'><AlertDescription>{board.error}</AlertDescription></Alert>}
                      </div>
                    </CardContent>
                    <CardFooter>
                      <div className='flex flex-wrap gap-2'>
                        <Button type='button' size='sm' variant='outline' onClick={() => setDetail(board)}>详情</Button>
                        {canStart && (board.steps.length ? (
                          <Button type='button' size='sm' disabled={mutation.isPending}
                            onClick={() => mutation.mutate({ board, action: 'advance' })}>推进任务</Button>
                        ) : <>
                          <Button type='button' size='sm' disabled={mutation.isPending}
                            onClick={() => mutation.mutate({ board, action: 'triage' })}>分解任务</Button>
                          <Button type='button' size='sm' variant='outline' disabled={mutation.isPending}
                            onClick={() => mutation.mutate({ board, action: 'run' })}>直接执行</Button>
                          <Button type='button' size='sm' variant='outline' onClick={() => setEditor(board)}>配置</Button>
                        </>)}
                        {canWrite && !active(board) && (
                          <Button type='button' size='sm' variant='destructive' onClick={() => setConfirm(board)}>删除</Button>
                        )}
                      </div>
                    </CardFooter>
                  </Card>
                )
              })}
            </section>
          })}
        </div>
      )}
      {boards.hasNextPage && (
        <Button variant='outline' className='self-center' disabled={boards.isFetching} onClick={() => void boards.fetchNextPage({ cancelRefetch: false })}>加载更多</Button>
      )}
      {editor && <CollaborationEditor key={editor === 'new' ? editor : editor.id} scope={scope}
        board={editor === 'new' ? undefined : editor} close={() => setEditor(null)}
        onSaved={() => { setEditor(null); void refresh() }} />}
      {detail && <BoardDetail key={detail.id} scope={scope} board={rows.find((row) => row.id === detail.id) ?? detail}
        close={() => setDetail(null)} />}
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

function BoardDetail({ scope, board: summary, close }: { scope: string; board: Board; close: () => void }) {
  const detail = useQuery({
    queryKey: ['collaboration', scope, 'detail', summary.id, summary.version],
    queryFn: () => collaborationApi.detail(summary.id),
  })
  const board = detail.data ?? summary
  const definition = board.definition
  const details = [
    ['成员', Object.values(definition.member_names).join('、')],
    ['编排 Profile', definition.member_names[definition.coordinator_id]],
    ['默认执行者', definition.member_names[definition.executor_id]],
    ['最大同时运行任务数', definition.max_parallel],
    ['自动分解', definition.auto_triage ? '启用' : '关闭'],
    ['自动推进子任务', definition.auto_advance ? '启用' : '关闭'],
    ['自动调度', definition.auto_dispatch ? '启用' : '关闭'],
    ['任务背景', definition.background], ['任务目标', definition.goal],
    ['约束', definition.constraints], ['验收标准', definition.acceptance],
  ] as const
  return <Sheet open onOpenChange={(open) => { if (!open) close() }}>
    <SheetContent className='sm:max-w-xl'>
      <SheetHeader>
        <SheetTitle>{definition.name}</SheetTitle>
        <SheetDescription>协作任务配置和步骤结果</SheetDescription>
      </SheetHeader>
      <ScrollArea className='min-h-0 flex-1 px-4' viewportClassName='p-1.5'>
        {detail.isError && <Alert variant='destructive'><AlertDescription>{detail.error.message}</AlertDescription></Alert>}
        <ItemGroup>
          {details.map(([label, value]) => <Item key={label}>
            <ItemContent>
              <ItemTitle>{label}</ItemTitle>
              <p className='whitespace-pre-wrap break-words'>{value || '—'}</p>
            </ItemContent>
          </Item>)}
          {board.steps.map((step, index) => (
            <Item key={index} variant='outline'>
              <ItemContent>
                <ItemTitle>{step.title}</ItemTitle>
                <ItemDescription>{definition.member_names[step.agent_id] ?? step.agent_id}
                  {' · ' + (step.state === 'completed' ? '已完成' : step.state === 'failed' ? '失败' : '待执行')}
                  {step.parent !== null && ' · 父任务 ' + board.steps[step.parent]?.title}
                </ItemDescription>
                <p className='whitespace-pre-wrap break-words text-sm'>{step.output ?? step.error ?? step.instruction}</p>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </ScrollArea>
    </SheetContent>
  </Sheet>
}

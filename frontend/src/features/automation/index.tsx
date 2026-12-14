import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, ChevronDown, Clock3, Folder, Pencil, Play, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { ScopeBadge } from '@/components/scope-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty'
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { folderPath } from '@/features/personal-files/api'
import { Link } from '@/lib/router'
import { chatApi } from '@/features/chat/api'
import { automationApi, type AutomationAgent, type Run, type Task, type TaskOperation } from './api'
import { TaskEditor } from './editor'
import { frequencyLabels, scheduleLabel, scheduleTime, taskStatus } from './schedule'

const runStatus = { running: '运行中', completed: '已完成', failed: '失败', interrupted: '已中断' }
const messages: Record<TaskOperation, string> = { run: '已加入运行队列', pause: '任务已暂停', resume: '任务已启用', delete: '任务已删除' }

function NoResults({ text = '暂无结果' }: { text?: string }) {
  return <Empty className='p-5 md:p-5'><EmptyHeader><EmptyDescription>{text}</EmptyDescription></EmptyHeader></Empty>
}

function Column({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className='flex min-h-0 min-w-0 flex-col border-b last:border-b-0 lg:border-b-0 lg:border-r lg:last:border-r-0'>
      <header className='flex min-h-14 shrink-0 items-center justify-between gap-2 border-b px-4'>
        <h2 className='text-sm font-semibold'>{title}</h2>
        {actions}
      </header>
      <ScrollArea className='min-h-0 flex-1 lg:overflow-hidden' viewportClassName='p-1.5 [&>div]:!block'>
        {children}
      </ScrollArea>
    </section>
  )
}

function TaskState({ task }: { task: Task }) {
  return <Badge variant='outline'>
    {taskStatus(task)}
  </Badge>
}

function RunLog({ run, timezone }: { run: Run; timezone: string }) {
  const hasResult = Boolean(run.output || run.error || run.file_folder_id)
  const row = (
    <>
      <div className='flex min-w-0 flex-wrap items-center gap-2 text-left'>
        <Badge variant='outline'>
          {runStatus[run.status]}
        </Badge>
        <time dateTime={run.started_at} className='text-xs tabular-nums'>{scheduleTime(run.started_at, timezone, true)}</time>
      </div>
      <span className='flex shrink-0 items-center gap-1 text-xs text-muted-foreground'>
        {run.trigger === 'manual' ? '手动' : '计划'}
        {hasResult && <ChevronDown className='size-4' />}
      </span>
    </>
  )
  if (!hasResult) return <div className='flex items-center justify-between gap-2 rounded-md border px-3 py-2'>{row}</div>
  return (
    <Collapsible className='rounded-md border'>
      <CollapsibleTrigger asChild>
        <Button variant='ghost' className='h-auto min-h-9 w-full justify-between whitespace-normal px-3 py-2'>{row}</Button>
      </CollapsibleTrigger>
      <CollapsibleContent className='space-y-2 border-t p-3 text-sm'>
        {(run.error || run.output) && <p className='whitespace-pre-wrap break-words leading-relaxed'>{run.error ?? run.output}</p>}
        {run.file_folder_id && <Button asChild size='sm' variant='outline'>
          <Link to={folderPath(run.file_folder_id)}><Folder />查看生成文件</Link>
        </Button>}
        {run.finished_at && <p className='text-xs text-muted-foreground'>结束于 {scheduleTime(run.finished_at, timezone, true)}</p>}
      </CollapsibleContent>
    </Collapsible>
  )
}

function TaskDetails({ task, runs, agent, canWrite, busy, onEdit, onOperation, onDelete }: {
  task: Task
  runs: Run[]
  agent: AutomationAgent
  canWrite: boolean
  busy: boolean
  onEdit: () => void
  onOperation: (action: TaskOperation) => void
  onDelete: () => void
}) {
  const options = useQuery({ queryKey: ['automation-skill-options', agent.id],
    queryFn: ({ signal }) => chatApi.options(agent.id, signal), enabled: agent.available && task.skill_ids.length > 0 })
  const skills = new Map(options.data?.skills.map((skill) => [skill.id, skill.name]))
  const lessThanMinute = task.schedule.kind === 'interval' && task.schedule.unit === 'second'
  const rows = [
    ['绑定智能体', agent.name],
    ['执行频率', frequencyLabels[task.schedule.kind] + ' · ' + scheduleLabel(task.schedule)],
    ['下一次运行', scheduleTime(task.next_run_at, task.timezone, lessThanMinute)],
    ['执行时区', task.timezone],
    ['最近编辑', scheduleTime(task.updated_at, task.timezone)],
  ]
  return (
    <div className='space-y-4 p-2'>
      <Card className='gap-4 py-4'>
        <CardHeader className='gap-2 px-4'>
          <div className='flex min-w-0 flex-wrap items-center gap-2'>
            <CardTitle className='break-words text-base leading-relaxed'>{task.name}</CardTitle>
            <TaskState task={task} />
          </div>
          {canWrite && <div className='flex flex-wrap items-center gap-2'>
            <Button size='sm' variant='outline' disabled={busy || !agent.available || task.running || task.queued} onClick={() => onOperation('run')}><Play />立即运行</Button>
            <Button size='sm' variant='outline' disabled={busy || !agent.available} onClick={onEdit}><Pencil />编辑</Button>
            <Button size='icon-sm' variant='destructive' aria-label='删除任务' title='删除任务'
              disabled={busy || task.running} onClick={onDelete}><Trash2 /></Button>
          </div>}
        </CardHeader>
        <CardContent className='space-y-4 px-4'>
          <p className='whitespace-pre-wrap break-words text-sm leading-relaxed'>{task.description}</p>
          <dl className='grid gap-2 text-sm'>
            {rows.map(([label, value]) => <div key={label} className='grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2'>
              <dt className='text-muted-foreground'>{label}</dt><dd className='break-words'>{value}</dd>
            </div>)}
            <div className='grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2'>
              <dt className='text-muted-foreground'>附带技能</dt>
              <dd className='flex flex-wrap gap-1'>
                {task.skill_ids.length ? task.skill_ids.map((id) => <Badge key={id} variant='outline'>
                  {skills.get(id) ?? (agent.available && options.isPending ? '加载中…' : '不可用技能')}
                </Badge>) : '—'}
              </dd>
            </div>
            {canWrite && <div className='grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2'>
              <dt className='text-muted-foreground'>启用计划</dt>
              <dd><Switch aria-label='启用计划' checked={task.enabled}
                disabled={busy || (!task.enabled && !agent.available)}
                onCheckedChange={(enabled) => onOperation(enabled ? 'resume' : 'pause')} /></dd>
            </div>}
          </dl>
        </CardContent>
      </Card>
      <section aria-label='最近运行日志' className='space-y-2'>
        <h3 className='text-sm font-semibold'>最近运行日志</h3>
        {runs.length ? runs.map((run) => <RunLog key={run.id} run={run} timezone={task.timezone} />) : <NoResults />}
      </section>
    </div>
  )
}

export function AutomationPage({ canWrite }: { canWrite: boolean }) {
  const queryClient = useQueryClient()
  const [selection, setSelection] = useState<{ agentId?: string; taskId?: string }>({})
  const [editing, setEditing] = useState<Task | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Task | null>(null)
  const [busy, setBusy] = useState(false)
  const agents = useQuery({ queryKey: ['automation', 'agents'], queryFn: ({ signal }) => automationApi.agents(signal) })
  const allAgents = agents.data?.items ?? []
  const agent = allAgents.find((item) => item.id === selection.agentId) ?? allAgents[0]
  const agentId = agent?.id ?? ''
  const tasks = useInfiniteQuery({
    queryKey: ['automation', 'tasks', agentId], enabled: Boolean(agentId), initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => automationApi.tasks(agentId, pageParam, signal),
    getNextPageParam: (page) => page.next_offset ?? undefined,
    refetchInterval: 10_000,
  })
  const allTasks = tasks.data?.pages.flatMap((page) => page.items) ?? []
  const taskId = (selection.agentId === agentId ? selection.taskId : undefined) ?? allTasks[0]?.id
  const detail = useQuery({
    queryKey: ['automation', 'detail', taskId], enabled: Boolean(taskId),
    queryFn: ({ signal }) => automationApi.detail(taskId!, signal), refetchInterval: 3000,
  })
  const task = detail.data?.task

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['automation'] })
  }

  async function operate(target: Task, action: TaskOperation) {
    if (busy) return
    setBusy(true)
    try {
      await automationApi.operate(target.id, action)
      if (action === 'delete') {
        setDeleting(null)
        setSelection({ agentId: target.agent_id, taskId: allTasks.find((item) => item.id !== target.id)?.id })
        queryClient.setQueryData<typeof tasks.data>(['automation', 'tasks', target.agent_id], (previous) => previous && ({
          ...previous, pages: previous.pages.map((page) => ({ ...page, items: page.items.filter((item) => item.id !== target.id) })),
        }))
      }
      toast.success(messages[action])
      refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className='grid min-h-[32rem] min-w-0 grid-cols-1 rounded-xl border bg-background lg:h-[calc(100dvh-5rem)] lg:grid-cols-[minmax(9rem,0.72fr)_minmax(12rem,1fr)_minmax(17rem,1.65fr)]'>
        <Column title='智能体'>
          {agents.isPending ? <Skeleton className='m-2 h-14' /> : agents.isError ? <NoResults text='智能体加载失败' />
            : !allAgents.length ? <NoResults /> : allAgents.map((item) => (
              <Tooltip key={item.id}>
                <TooltipTrigger asChild>
                  <Item size='sm' variant={item.id === agentId ? 'muted' : 'default'} asChild className='w-full flex-nowrap hover:bg-accent'>
                    <button type='button' aria-pressed={item.id === agentId} onClick={() => setSelection({ agentId: item.id })}>
                      <ItemMedia variant='icon'><Bot /></ItemMedia>
                      <ItemContent className='min-w-0 text-left'>
                        <ItemTitle className='block w-full truncate'>{item.name}</ItemTitle>
                        <ItemDescription className='text-xs'>
                          {item.available && item.visibility ? <ScopeBadge scope={item.visibility} /> : '已不可用'}
                        </ItemDescription>
                      </ItemContent>
                    </button>
                  </Item>
                </TooltipTrigger>
                <TooltipContent>{item.name}</TooltipContent>
              </Tooltip>
            ))}
        </Column>
        <Column title='定时任务' actions={<div className='flex gap-2'>
          <Button size='icon-sm' variant='outline' aria-label='刷新' title='刷新' onClick={refresh}><RefreshCw /></Button>
          {canWrite && <Button size='sm' onClick={() => setEditing('new')}><Plus />新建</Button>}
        </div>}>
          {agent && tasks.isPending ? <Skeleton className='m-2 h-14' />
            : tasks.isError && !allTasks.length ? <NoResults text='任务加载失败' />
              : !allTasks.length ? <NoResults /> : allTasks.map((item) => (
                <Tooltip key={item.id}>
                  <TooltipTrigger asChild>
                    <Item size='sm' variant={item.id === taskId ? 'muted' : 'default'} asChild className='w-full flex-nowrap hover:bg-accent'>
                      <button type='button' aria-pressed={item.id === taskId} onClick={() => setSelection({ agentId, taskId: item.id })}>
                        <ItemMedia variant='icon'><Clock3 /></ItemMedia>
                        <ItemContent className='min-w-0 text-left'>
                          <ItemTitle className='block w-full truncate'>{item.name}</ItemTitle>
                          <ItemDescription className='line-clamp-1 text-xs'>{scheduleLabel(item.schedule)}</ItemDescription>
                        </ItemContent>
                        <TaskState task={item} />
                      </button>
                    </Item>
                  </TooltipTrigger>
                  <TooltipContent>{item.name}</TooltipContent>
                </Tooltip>
              ))}
          {tasks.hasNextPage && <Button size='sm' variant='ghost' disabled={tasks.isFetchingNextPage} className='my-2 w-full'
            onClick={() => void tasks.fetchNextPage()}>加载更多</Button>}
        </Column>
        <Column title='任务详情'>
          {agent && task && task.agent_id === agent.id ? (
            <TaskDetails task={task} runs={detail.data?.runs ?? []} agent={agent} canWrite={canWrite} busy={busy}
              onEdit={() => setEditing(task)} onOperation={(action) => void operate(task, action)} onDelete={() => setDeleting(task)} />
          ) : taskId && detail.isPending ? <Skeleton className='m-2 h-28' />
            : detail.isError ? <NoResults text='任务详情加载失败' /> : <NoResults text='选择任务查看详情' />}
        </Column>
      </div>
      {editing && <TaskEditor task={editing === 'new' ? undefined : editing} agent={agent}
        timezone={agents.data?.timezone ?? ''} close={() => setEditing(null)}
        onSave={(saved) => {
          setSelection({ agentId: saved.agent_id, taskId: saved.id })
          setEditing(null)
          refresh()
        }} />}
      <AlertDialog open={Boolean(deleting)} onOpenChange={(open) => { if (!open && !busy) setDeleting(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除任务</AlertDialogTitle>
            <AlertDialogDescription>删除「{deleting?.name}」及其运行日志。此操作无法撤销。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild><Button variant='outline' disabled={busy}>取消</Button></AlertDialogCancel>
            <Button variant='destructive' disabled={busy} onClick={() => { if (deleting) void operate(deleting, 'delete') }}>删除</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Folder, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Field, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { TableEmptyState } from '@/components/table-empty-state'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { folderPath } from '@/features/personal-files/api'
import { Link } from '@/lib/router'
import { automationApi, type Run, type RunDeletionTarget, type Task } from './api'
import { scheduleTime } from './schedule'

const runStatus = { running: '运行中', completed: '已完成', failed: '失败', interrupted: '已中断' }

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


export function RunHistory({ task, canWrite, canDeleteFiles }: {
  task: Task; canWrite: boolean; canDeleteFiles: boolean
}) {
  const client = useQueryClient()
  const paging = useServerTablePage(task.id)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [preparing, setPreparing] = useState(false)
  const [plan, setPlan] = useState<RunDeletionTarget[] | null>(null)
  const history = useQuery({
    queryKey: ['automation', 'runs', task.id, paging.offset, paging.pageSize],
    queryFn: ({ signal }) => automationApi.runs(task.id, paging.offset, paging.pageSize, signal),
    refetchInterval: task.running || task.queued || task.enabled ? 3000 : false,
  })
  const rows = history.data?.items ?? []
  const selectable = rows.filter(run => run.status !== 'running')
  const allSelected = selectable.length > 0 && selectable.every(run => selected.has(run.id))
  const partiallySelected = selectable.some(run => selected.has(run.id))
  const blocked = preparing || plan !== null

  function select(ids: string[], checked: boolean) {
    setSelected(current => {
      const next = new Set(current)
      for (const id of ids) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  async function prepare(ids: string[] | null) {
    if (blocked) return
    setPreparing(true)
    try {
      const result = await automationApi.deletionPlan(task.id, ids)
      if (!result.items.length) {
        toast.info('暂无可删除的运行日志')
        setSelected(new Set())
        void history.refetch()
        return
      }
      setPlan(result.items)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法获取待删除日志')
    } finally {
      setPreparing(false)
    }
  }

  function deleted() {
    setPlan(null)
    setSelected(new Set())
    paging.onPageChange(0)
    void client.invalidateQueries({ queryKey: ['automation', 'runs', task.id] })
    void client.invalidateQueries({ queryKey: ['personal-files'] })
  }

  return <section aria-label='最近运行日志' className='space-y-3'>
    <div className='flex flex-wrap items-center gap-2'>
      <h3 className='text-sm font-semibold'>最近运行日志</h3>
      {canWrite && <div className='ms-auto flex flex-wrap items-center gap-2'>
        <Button size='sm' variant='outline' disabled={!selected.size || blocked} onClick={() => void prepare([...selected])}>
          <Trash2 />删除所选{selected.size ? ' (' + selected.size + ')' : ''}
        </Button>
        <Button size='sm' variant='destructive' disabled={!history.data?.deletable_total || blocked}
          onClick={() => void prepare(null)}>清空日志</Button>
      </div>}
    </div>
    {canWrite && rows.length > 0 && <div className='flex items-center gap-2'>
      <Checkbox id={'select-runs-' + task.id} checked={allSelected ? true : partiallySelected ? 'indeterminate' : false}
        disabled={blocked || !selectable.length} onCheckedChange={checked => select(selectable.map(run => run.id), checked === true)} />
      <label htmlFor={'select-runs-' + task.id} className='text-xs text-muted-foreground'>全选本页</label>
    </div>}
    {history.isError && <div className='flex items-center gap-2 text-sm text-muted-foreground'>
      无法加载运行日志<Button size='sm' variant='outline' onClick={() => void history.refetch()}>重试</Button>
    </div>}
    {history.isPending ? <Skeleton className='h-12 w-full' /> : rows.length ? rows.map(run =>
      <div className='flex min-w-0 items-start gap-2' key={run.id}>
        {canWrite && <Checkbox className='mt-3' aria-label={'选择运行日志 ' + scheduleTime(run.started_at, task.timezone, true)}
          checked={selected.has(run.id)} disabled={blocked || run.status === 'running'}
          onCheckedChange={checked => select([run.id], checked === true)} />}
        <div className='min-w-0 flex-1'><RunLog run={run} timezone={task.timezone} /></div>
      </div>
    ) : !history.isError && <TableEmptyState />}
    <TablePagination {...paging} pageCount={tablePageCount(history.data?.total, paging.pageSize)} pending={history.isFetching} />
    {plan && <ConfirmRunDeletion task={task} plan={plan} canDeleteFiles={canDeleteFiles}
      close={() => setPlan(null)} onDeleted={deleted} />}
  </section>
}

function ConfirmRunDeletion({ task, plan, canDeleteFiles, close, onDeleted }: {
  task: Task
  plan: RunDeletionTarget[]
  canDeleteFiles: boolean
  close: () => void
  onDeleted: () => void
}) {
  const checkboxId = useId()
  const folders = plan.filter(item => item.folder_id !== null)
  const [index, setIndex] = useState(-1)
  const [deleteFolders, setDeleteFolders] = useState<Set<string>>(new Set())
  const [applyAll, setApplyAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const current = folders[index]

  async function submit(confirmed: Set<string>) {
    if (busy) return
    setBusy(true)
    try {
      const result = await automationApi.deleteRuns(task.id, plan.map(item => ({
        id: item.id, folder_id: confirmed.has(item.id) ? item.folder_id : null,
      })))
      toast.success('已删除 ' + result.deleted + ' 条运行日志' +
        (result.folders_deleted ? '，清理 ' + result.folders_deleted + ' 个目录' : ''))
      if (result.skipped) toast.info(result.skipped + ' 条日志已不存在或无法删除')
      onDeleted()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除运行日志失败')
    } finally {
      setBusy(false)
    }
  }

  function choose(remove: boolean) {
    const next = new Set(deleteFolders)
    for (const item of applyAll ? folders.slice(index) : [current]) {
      if (remove) next.add(item.id)
      else next.delete(item.id)
    }
    if (applyAll || index === folders.length - 1) {
      void submit(next)
    } else {
      setDeleteFolders(next)
      setIndex(index + 1)
    }
  }

  return <AlertDialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{current ? '同时删除生成文件目录？' : '删除运行日志？'}</AlertDialogTitle>
        <AlertDialogDescription>
          {current ? <>
            第 {index + 1} / {folders.length} 个目录 · {scheduleTime(current.started_at, task.timezone, true)}
            <br />{current.folder_name}<br />删除目录将同时删除其内部全部文件。跳过则保留目录，仅删除运行日志。
          </> : <>
            将删除 {plan.length} 条已结束的运行日志。{folders.length > 0
              ? canDeleteFiles ? '其中 ' + folders.length + ' 条存在生成文件目录，下一步确认是否同时删除。'
                : '当前账号没有网盘删除权限，生成文件目录将保留。'
              : '没有需要确认的生成文件目录。'}
          </>}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {current && index < folders.length - 1 && <Field orientation='horizontal'>
        <Checkbox id={checkboxId} checked={applyAll} onCheckedChange={checked => setApplyAll(checked === true)} disabled={busy} />
        <FieldLabel htmlFor={checkboxId}>对后续目录执行相同操作</FieldLabel>
      </Field>}
      <AlertDialogFooter>
        <Button variant='outline' disabled={busy} onClick={close}>取消</Button>
        {current ? <>
          <Button variant='outline' disabled={busy} onClick={() => choose(false)}>跳过</Button>
          <Button variant='destructive' disabled={busy} onClick={() => choose(true)}>删除目录</Button>
        </> : <Button variant='destructive' disabled={busy} onClick={() => {
          if (canDeleteFiles && folders.length) setIndex(0)
          else void submit(new Set())
        }}>{canDeleteFiles && folders.length ? '继续' : busy ? '正在删除…' : '删除日志'}</Button>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

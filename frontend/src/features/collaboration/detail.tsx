import { RunTrace } from '@/features/chat/run-trace'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import { ResourceCreator } from '@/components/username-avatar'
import { formatTableDate } from '@/lib/table-date'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { collaborationApi, type Action, type Board, type BoardStep, type StepAction } from './api'
import { CandidateRoster, RelationshipGraph, stepStates } from './relations'

export function BoardDetail({ scope, board: summary, canWrite, onChanged, onConfigure, onDelete, close }: {
  scope: string; board: Board; canWrite: boolean; onChanged: () => void; onConfigure: (board: Board) => void; onDelete: (board: Board) => void; close: () => void
}) {
  const client = useQueryClient()
  const key = ['collaboration', scope, 'detail', summary.id]
  const detail = useQuery({ queryKey: key, queryFn: () => collaborationApi.detail(summary.id) })
  const { data, refetch } = detail
  useEffect(() => {
    if (data && data.version < summary.version) void refetch({ cancelRefetch: false })
  }, [data, refetch, summary.version])
  const board = data ?? summary
  const definition = board.definition
  const [editIndex, setEditIndex] = useState<number>()
  const [inspectIndex, setInspectIndex] = useState<number>()
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null)
  const operation = useMutation({
    mutationFn: (input: { action: Action } | { index: number; action: StepAction }) =>
      'index' in input ? collaborationApi.actOnStep(board, input.index, input.action) : collaborationApi.act(board, input.action),
    onSuccess: (next) => {
      client.setQueryData<Board>(key, (previous) => ({ candidate_names: previous?.candidate_names, ...next }))
      void client.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false })
      setEditIndex(undefined)
      onChanged()
      toast.success('协作任务已更新')
    },
    onError: (error: Error) => {
      toast.error(error.message)
      void detail.refetch({ cancelRefetch: false })
      onChanged()
    },
  })
  const editable = canWrite && !detail.isPending && !detail.isError && board.version >= summary.version
  const completed = board.steps.filter((step) => step.state === 'completed').length
  const inspected = inspectIndex === undefined ? undefined : board.steps[inspectIndex]
  const parent = inspected?.parent == null ? undefined : board.steps[inspected.parent]
  const canInspectEdit = editable && inspected?.state !== 'completed'

  return <Sheet open onOpenChange={(open) => { if (!open) close() }}>
    <SheetContent side='right' className='w-full gap-0 overflow-hidden sm:max-w-5xl'>
      <SheetHeader className='shrink-0 border-b pe-12'>
        <SheetTitle>{definition.name}</SheetTitle>
        <SheetDescription>{definition.team_name ?? '协作任务'} · <span role='status'>{completed}/{board.steps.length} 个步骤已完成</span></SheetDescription>
        <dl className='flex flex-wrap items-center gap-x-6 gap-y-2 text-sm'>
          <div className='flex min-w-0 items-center gap-2'>
            <dt className='shrink-0 text-muted-foreground'>创建者</dt>
            <dd className='min-w-0'><ResourceCreator user={board.creator} username={board.creator_username} /></dd>
          </div>
          <div className='flex items-center gap-2'>
            <dt className='text-muted-foreground'>开始时间</dt>
            <dd className='tabular-nums'>{board.started_at ? <time dateTime={board.started_at}>
              {formatTableDate(board.started_at)}
            </time> : '—'}</dd>
          </div>
        </dl>
      </SheetHeader>
      {detail.isError && <Alert variant='destructive' className='mx-4 mt-4 w-auto shrink-0'><AlertDescription>{detail.error.message}</AlertDescription></Alert>}
      <ScrollArea className='min-h-0 flex-1 p-4' viewportClassName='p-1.5'>
        <div className='flex flex-col gap-4'>
          <Card>
            <CardHeader><CardTitle>任务规划</CardTitle></CardHeader>
            <CardContent>
              {board.error && <Alert variant='destructive'><AlertDescription>{board.error}</AlertDescription></Alert>}
              {board.steps.length
                ? <RelationshipGraph board={board} selectedAgent={selectedAgent} onInspect={setInspectIndex} />
                : <Empty><EmptyHeader><EmptyTitle>
                  {board.phase === 'triage' && board.busy ? '正在规划步骤' :
                    board.phase === 'triage' && board.state === 'queued' ? '等待规划' : '暂无任务步骤'}
                </EmptyTitle></EmptyHeader></Empty>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>候选智能体</CardTitle></CardHeader>
            <CardContent>
              {Object.keys(board.candidate_names ?? definition.member_names).length
                ? <CandidateRoster board={board} selectedAgent={selectedAgent} onSelect={setSelectedAgent} />
                : <p className='text-sm text-muted-foreground'>暂无可用成员</p>}
            </CardContent>
          </Card>
        </div>
      </ScrollArea>
      {canWrite && <SheetFooter className='shrink-0 flex-row flex-wrap items-center border-t'>
        {editable && <div className='flex flex-wrap items-center gap-2'>
          {['queued', 'running', 'waiting'].includes(board.state) &&
            <Button size='sm' variant='outline' disabled={operation.isPending} onClick={() => operation.mutate({ action: 'pause' })}>暂停调度</Button>}
          {['waiting', 'failed'].includes(board.state) && !board.busy && board.steps.some((step) =>
            (step.state === 'pending' || step.state === 'failed') &&
            (step.parent === null || board.steps[step.parent]?.state === 'completed')) &&
            <Button size='sm' disabled={operation.isPending} onClick={() => operation.mutate({ action: 'advance' })}>推进任务</Button>}
          {board.state === 'paused' &&
            <Button size='sm' disabled={operation.isPending} onClick={() => operation.mutate({ action: 'resume' })}>继续调度</Button>}
          {!board.steps.length && (board.state === 'draft' || board.state === 'failed') && <>
            <Button size='sm' disabled={operation.isPending} onClick={() => operation.mutate({ action: 'triage' })}>{board.state === 'failed' ? '重新分解' : '分解任务'}</Button>
          </>}
        </div>}
        <div className='ms-auto flex justify-end gap-2'>
          <Button type='button' variant='outline' size='sm'
            disabled={!editable || operation.isPending} onClick={() => onConfigure(board)}>配置</Button>
          <Button type='button' variant='destructive' size='sm'
            disabled={!editable || operation.isPending || board.busy || board.state === 'queued' || board.state === 'running'}
            onClick={() => onDelete(board)}>删除</Button>
        </div>
      </SheetFooter>}
      {inspectIndex !== undefined && inspected && <StepDetails step={inspected}
        agentName={board.candidate_names?.[inspected.agent_id] ?? definition.member_names[inspected.agent_id] ?? '成员已变更'}
        parentName={parent?.title} blocked={parent !== undefined && parent.state !== 'completed'}
        editable={canInspectEdit} busy={operation.isPending} paused={board.state === 'paused'}
        onClose={() => setInspectIndex(undefined)} onEdit={() => {
          setInspectIndex(undefined)
          setEditIndex(inspectIndex)
        }}
        onAction={(action) => operation.mutate({ index: inspectIndex, action: { action } })} />}
      {editIndex !== undefined && board.steps[editIndex] && <StepEditor key={editIndex} scope={scope} board={board}
        step={board.steps[editIndex]} saving={operation.isPending} onClose={() => setEditIndex(undefined)}
        onSave={(action) => operation.mutate({ index: editIndex, action })} />}
    </SheetContent>
  </Sheet>
}

type StepCommand = 'run' | 'pause' | 'resume'

function StepDetails({ step, blocked, parentName, agentName, editable, busy, paused, onClose, onEdit, onAction }: {
  step: BoardStep; blocked: boolean; parentName?: string; agentName: string; editable: boolean; busy: boolean; paused: boolean
  onClose: () => void; onEdit: () => void; onAction: (action: StepCommand) => void
}) {
  const canRun = ['pending', 'paused', 'failed'].includes(step.state) && !paused
  const canPause = ['pending', 'queued', 'running'].includes(step.state)
  const canEdit = step.state !== 'running' && step.state !== 'completed'
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent expandable className='flex max-h-[85dvh] flex-col overflow-hidden'>
      <DialogHeader className='shrink-0 pe-14'>
        <DialogTitle>{step.title}</DialogTitle>
        <DialogDescription>
          {agentName} · {blocked && step.state === 'pending' ? '等待前置步骤' : stepStates[step.state].label}
          {parentName ? ' · 前置步骤 ' + parentName : ''}
        </DialogDescription>
      </DialogHeader>
      <ScrollArea type='auto' className='flex min-h-0 flex-auto overflow-hidden' viewportClassName='h-auto min-w-0 p-1.5'>
        <div className='flex flex-col gap-2 text-sm'>
          <p className='whitespace-pre-wrap [overflow-wrap:anywhere]'>{step.instruction}</p>
          {step.error && <Alert variant='destructive'><AlertDescription>{step.error}</AlertDescription></Alert>}
          <RunTrace steps={(step.tools ?? []).map((tool, index) => {
            const stale = tool.status === 'running' && step.state === 'failed'
            return {
              ...tool, kind: 'tool', id: tool.id ?? String(index), title: tool.title ?? tool.name ?? '工具调用',
              status: stale ? 'failed' : tool.status,
              detail: stale ? step.error : tool.detail,
            }
          })} />
          {step.output && <p className='whitespace-pre-wrap [overflow-wrap:anywhere]'>{step.output}</p>}
        </div>
      </ScrollArea>
      {editable && <DialogFooter className='shrink-0'>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant='outline' size='sm' disabled={busy}>操作</Button></DropdownMenuTrigger>
          <DropdownMenuContent align='end'>
            {canRun && <DropdownMenuItem disabled={blocked} onSelect={() => onAction('run')}>
              {step.state === 'failed' ? '重试此步骤' : '单独执行'}
            </DropdownMenuItem>}
            {canPause && <DropdownMenuItem onSelect={() => onAction('pause')}>暂停此步骤</DropdownMenuItem>}
            {step.state === 'paused' && <DropdownMenuItem onSelect={() => onAction('resume')}>恢复待执行</DropdownMenuItem>}
            {canEdit && <DropdownMenuItem onSelect={onEdit}>调整执行者与指令</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </DialogFooter>}
    </DialogContent>
  </Dialog>
}

function StepEditor({ scope, board, step, saving, onClose, onSave }: {
  scope: string; board: Board; step: BoardStep; saving: boolean; onClose: () => void; onSave: (action: StepAction) => void
}) {
  const id = useId()
  const [agentId, setAgentId] = useState(step.agent_id)
  const [instruction, setInstruction] = useState(step.instruction)
  const options = useQuery({ queryKey: ['collaboration', scope, 'options'], queryFn: collaborationApi.options, staleTime: 0 })
  const definition = board.definition
  const available = definition.team_id
    ? options.data?.teams.find((team) => team.id === definition.team_id)?.members ?? [] : definition.agent_ids
  const members = options.data?.agents.filter((agent) => available.includes(agent.id)) ?? []
  const valid = members.some((agent) => agent.id === agentId) && Boolean(instruction.trim())

  return <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
    <DialogContent expandable className='flex max-h-[85dvh] flex-col overflow-hidden'>
      <DialogHeader className='shrink-0 pe-14'>
        <DialogTitle>调整步骤</DialogTitle>
        <DialogDescription>{step.title}</DialogDescription>
      </DialogHeader>
      {options.isError && <Alert variant='destructive'><AlertDescription>{options.error.message}</AlertDescription></Alert>}
      <ScrollArea type='auto' className='flex min-h-0 flex-auto overflow-hidden' viewportClassName='h-auto min-w-0 p-1.5'>
        <form id={id} onSubmit={(event) => {
          event.preventDefault()
          if (valid && !saving) onSave({ action: 'assign', agent_id: agentId, instruction: instruction.trim() })
        }}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={id + '-agent'}>执行者</FieldLabel>
              <Select value={members.some((agent) => agent.id === agentId) ? agentId : ''} onValueChange={setAgentId} disabled={saving || !members.length}>
                <SelectTrigger id={id + '-agent'}><SelectValue placeholder='选择执行者' /></SelectTrigger>
                <SelectContent>{members.map((agent) => <SelectItem key={agent.id} value={agent.id}>{agent.name}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor={id + '-instruction'}>步骤指令</FieldLabel>
              <Textarea id={id + '-instruction'} rows={5} value={instruction} onChange={(event) => setInstruction(event.target.value)}
                required maxLength={4000} disabled={saving} />
            </Field>
          </FieldGroup>
        </form>
      </ScrollArea>
      <DialogFooter className='shrink-0'>
        <Button variant='outline' onClick={onClose} disabled={saving}>取消</Button>
        <Button type='submit' form={id} disabled={!valid || saving}>保存</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { StatusBadge } from '@/components/status-badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { collaborationApi, type Action, type Board, type BoardStep, type StepAction } from './api'
import { CandidateRoster, RelationshipGraph, stepStates } from './relations'

export function BoardDetail({ scope, board: summary, canWrite, onChanged, onRestart, close }: {
  scope: string; board: Board; canWrite: boolean; onChanged: () => void; onRestart: (board: Board) => void; close: () => void
}) {
  const client = useQueryClient()
  const key = ['collaboration', scope, 'detail', summary.id, summary.version]
  const detail = useQuery({ queryKey: key, queryFn: () => collaborationApi.detail(summary.id) })
  const board = detail.data && detail.data.version >= summary.version ? detail.data : summary
  const definition = board.definition
  const [editIndex, setEditIndex] = useState<number>()
  const operation = useMutation({
    mutationFn: (input: { action: Action } | { index: number; action: StepAction }) =>
      'index' in input ? collaborationApi.actOnStep(board, input.index, input.action) : collaborationApi.act(board, input.action),
    onSuccess: (next) => {
      client.setQueryData(key, next)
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
  const editable = canWrite && !detail.isPending && !detail.isError
  const completed = board.steps.filter((step) => step.state === 'completed').length
  const details = [
    ['编排 Profile', definition.member_names[definition.coordinator_id]],
    ['默认执行者', definition.member_names[definition.executor_id]],
    ['最大同时运行任务数', definition.max_parallel],
    ['自动分解', definition.auto_triage ? '启用' : '关闭'],
    ['自动推进子任务', definition.auto_advance ? '启用' : '关闭'],
    ['自动调度', definition.auto_dispatch ? '启用' : '关闭'],
    ['任务背景', definition.background], ['任务目标', definition.goal],
    ['约束', definition.constraints], ['验收标准', definition.acceptance],
  ] as const

  const children = new Map<number | null, number[]>()
  board.steps.forEach((step, index) => {
    children.set(step.parent, [...(children.get(step.parent) ?? []), index])
  })

  function renderStep(index: number) {
    const step = board.steps[index]
    const parent = step.parent === null ? undefined : board.steps[step.parent]
    const blocked = parent !== undefined && parent.state !== 'completed'
    return <StepItem key={index} step={step} blocked={blocked} parentName={parent?.title} number={index + 1}
      agentName={definition.member_names[step.agent_id] ?? '成员已变更'} editable={editable}
      busy={operation.isPending} paused={board.state === 'paused'} onEdit={() => setEditIndex(index)}
      onAction={(action) => operation.mutate({ index, action: { action } })} />
  }

  function tree(parent: number | null, depth = 0) {
    const indexes = children.get(parent)
    if (!indexes?.length) return null
    return <ol className={depth > 0 && depth <= 4 ? 'ms-3 flex flex-col gap-2 border-s ps-3' : 'flex flex-col gap-2'}>
      {indexes.map((index) => <li key={index} className='flex min-w-0 flex-col gap-2'>
        {renderStep(index)}
        {tree(index, depth + 1)}
      </li>)}
    </ol>
  }

  return <Sheet open onOpenChange={(open) => { if (!open) close() }}>
    <SheetContent className='sm:max-w-5xl'>
      <SheetHeader>
        <SheetTitle>{definition.name}</SheetTitle>
        <SheetDescription>{definition.team_name ?? '协作任务'} · <span role='status'>{completed}/{board.steps.length} 个步骤已完成</span></SheetDescription>
      </SheetHeader>
      <Tabs defaultValue='plan' className='min-h-0 flex-1 px-4'>
        <TabsList className='self-start' aria-label='协作任务详情'>
          <TabsTrigger value='plan'>推进与协作</TabsTrigger>
          <TabsTrigger value='config'>协作配置</TabsTrigger>
        </TabsList>
        {detail.isError && <Alert variant='destructive'><AlertDescription>{detail.error.message}</AlertDescription></Alert>}
        <TabsContent value='plan' className='min-h-0'>
          <ScrollArea className='h-full' viewportClassName='p-1.5'>
            <div className='flex flex-col gap-4'>
              <Card>
                <CardHeader><CardTitle>候选智能体</CardTitle></CardHeader>
                <CardContent>
                  {Object.keys(board.candidate_names ?? definition.member_names).length
                    ? <CandidateRoster board={board} />
                    : <p className='text-sm text-muted-foreground'>暂无可用成员</p>}
                </CardContent>
              </Card>
              <div className='grid items-start gap-4 lg:grid-cols-2'>
                <Card className='min-w-0'>
                  <CardHeader><CardTitle>任务推进</CardTitle></CardHeader>
                  <CardContent>
                    {board.error && <Alert variant='destructive'><AlertDescription>{board.error}</AlertDescription></Alert>}
                    {tree(null) ?? <Empty><EmptyHeader><EmptyTitle>
                      {board.phase === 'triage' && board.busy ? '正在规划步骤' :
                        board.phase === 'triage' && board.state === 'queued' ? '等待规划' : '暂无任务步骤'}
                    </EmptyTitle></EmptyHeader></Empty>}
                  </CardContent>
                </Card>
                <Card className='min-w-0 lg:sticky lg:top-1.5'>
                  <CardHeader><CardTitle>协作关系</CardTitle></CardHeader>
                  <CardContent>
                    {board.steps.length ? <RelationshipGraph board={board} /> :
                      <Empty><EmptyHeader><EmptyTitle>暂无步骤关系</EmptyTitle></EmptyHeader></Empty>}
                  </CardContent>
                </Card>
              </div>
            </div>
          </ScrollArea>
        </TabsContent>
        <TabsContent value='config' className='min-h-0 flex-col gap-2 data-[state=active]:flex'>
          {canWrite && <Button className='self-end' variant='outline' disabled={!editable || operation.isPending}
            onClick={() => onRestart(board)}>修改配置并重开</Button>}
          <ScrollArea className='min-h-0 flex-1' viewportClassName='p-1.5'>
            <ItemGroup>
              {details.map(([label, value]) => <Item key={label}><ItemContent>
                <ItemTitle>{label}</ItemTitle>
                <p className='whitespace-pre-wrap break-words'>{value || '—'}</p>
              </ItemContent></Item>)}
            </ItemGroup>
          </ScrollArea>
        </TabsContent>
      </Tabs>
      {editable && <SheetFooter>
        {['queued', 'running', 'waiting'].includes(board.state) &&
          <Button variant='outline' disabled={operation.isPending} onClick={() => operation.mutate({ action: 'pause' })}>暂停调度</Button>}
        {['waiting', 'failed'].includes(board.state) && !board.busy && board.steps.some((step) =>
          (step.state === 'pending' || step.state === 'failed') &&
          (step.parent === null || board.steps[step.parent]?.state === 'completed')) &&
          <Button disabled={operation.isPending} onClick={() => operation.mutate({ action: 'advance' })}>推进任务</Button>}
        {board.state === 'paused' &&
          <Button disabled={operation.isPending} onClick={() => operation.mutate({ action: 'resume' })}>继续调度</Button>}
        {!board.steps.length && (board.state === 'draft' || board.state === 'failed') && <>
          <Button variant='outline' disabled={operation.isPending} onClick={() => operation.mutate({ action: 'run' })}>直接执行</Button>
          <Button disabled={operation.isPending} onClick={() => operation.mutate({ action: 'triage' })}>分解任务</Button>
        </>}
      </SheetFooter>}
      {editIndex !== undefined && board.steps[editIndex] && <StepEditor key={editIndex} scope={scope} board={board}
        step={board.steps[editIndex]} saving={operation.isPending} onClose={() => setEditIndex(undefined)}
        onSave={(action) => operation.mutate({ index: editIndex, action })} />}
    </SheetContent>
  </Sheet>
}

type StepCommand = 'run' | 'pause' | 'resume'

function StepItem({ step, number, blocked, parentName, agentName, editable, busy, paused, onEdit, onAction }: {
  step: BoardStep; number: number; blocked: boolean; parentName?: string; agentName: string; editable: boolean; busy: boolean; paused: boolean
  onEdit: () => void; onAction: (action: StepCommand) => void
}) {
  const state = stepStates[step.state]
  const canRun = ['pending', 'paused', 'failed'].includes(step.state) && !paused
  const canPause = ['pending', 'queued', 'running'].includes(step.state)
  const canEdit = step.state !== 'running' && step.state !== 'completed'
  return (
    <Collapsible>
      <Item variant='outline'>
        <ItemContent>
          <ItemTitle>{number}. {step.title}</ItemTitle>
          <ItemDescription>{agentName}{parentName ? ' · 父任务 ' + parentName : ''}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <StatusBadge tone={state.tone}>{blocked && step.state === 'pending' ? '等待父任务' : state.label}</StatusBadge>
          {editable && step.state !== 'completed' && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button type='button' variant='outline' size='sm' disabled={busy}
                aria-label={'操作 ' + step.title}>操作</Button></DropdownMenuTrigger>
              <DropdownMenuContent align='end'>
                {canRun && <DropdownMenuItem disabled={blocked} onSelect={() => onAction('run')}>
                  {step.state === 'failed' ? '重试此步骤' : '单独执行'}
                </DropdownMenuItem>}
                {canPause && <DropdownMenuItem onSelect={() => onAction('pause')}>暂停此步骤</DropdownMenuItem>}
                {step.state === 'paused' && <DropdownMenuItem onSelect={() => onAction('resume')}>恢复待执行</DropdownMenuItem>}
                {canEdit && <DropdownMenuItem onSelect={onEdit}>调整执行者与指令</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <CollapsibleTrigger asChild>
            <Button type='button' size='icon-sm' variant='ghost' aria-label={'查看步骤内容 ' + step.title}><ChevronDown aria-hidden='true' /></Button>
          </CollapsibleTrigger>
        </ItemActions>
        <CollapsibleContent className='w-full min-w-0'>
          <div className='flex flex-col gap-2'>
            <p className='whitespace-pre-wrap break-words text-sm'>{step.instruction}</p>
            {step.error && <Alert variant='destructive'><AlertDescription>{step.error}</AlertDescription></Alert>}
            {step.output && <p className='whitespace-pre-wrap break-words text-sm'>{step.output}</p>}
          </div>
        </CollapsibleContent>
      </Item>
    </Collapsible>
  )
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
    <DialogContent>
      <DialogHeader>
        <DialogTitle>调整步骤</DialogTitle>
        <DialogDescription>{step.title}</DialogDescription>
      </DialogHeader>
      {options.isError && <Alert variant='destructive'><AlertDescription>{options.error.message}</AlertDescription></Alert>}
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
      <DialogFooter>
        <Button variant='outline' onClick={onClose} disabled={saving}>取消</Button>
        <Button type='submit' form={id} disabled={!valid || saving}>保存</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

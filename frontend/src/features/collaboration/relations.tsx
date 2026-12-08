import { Controls, MarkerType, type Edge, type Node as FlowNode, type NodeProps } from '@xyflow/react'
import { CircleCheck, CircleDashed, CirclePause, CircleX, Clock3, LoaderCircle } from 'lucide-react'
import { Canvas } from '@/components/ai-elements/canvas'
import { Node, NodeHeader, NodeTitle } from '@/components/ai-elements/node'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Item } from '@/components/ui/item'
import { cn } from '@/lib/utils'
import type { Board, BoardStep } from './api'

export const stepStates = {
  pending: { label: '待执行', tone: 'neutral', Icon: CircleDashed, color: 'text-muted-foreground' },
  queued: { label: '排队中', tone: 'warning', Icon: Clock3, color: 'text-muted-foreground' },
  running: { label: '执行中', tone: 'info', Icon: LoaderCircle, color: 'text-primary' },
  paused: { label: '已暂停', tone: 'warning', Icon: CirclePause, color: 'text-muted-foreground' },
  completed: { label: '成功', tone: 'success', Icon: CircleCheck, color: 'text-emerald-600' },
  failed: { label: '失败', tone: 'danger', Icon: CircleX, color: 'text-destructive' },
} as const

type StepNode = FlowNode<{
  step: BoardStep
  agent: string
  index: number
  blocked: boolean
  highlighted: boolean
  hasChildren: boolean
  onInspect: (index: number) => void
}, 'step'>

function RelationshipNode({ id, data }: NodeProps<StepNode>) {
  const { step, agent, index, blocked, highlighted, hasChildren, onInspect } = data
  const { label, tone, Icon, color } = stepStates[step.state]
  const state = blocked && step.state === 'pending' ? '等待前置步骤' : label
  return <Node handles={{ target: step.parent !== null, source: hasChildren }}
    className={cn('w-64', highlighted && 'ring-2 ring-primary ring-offset-2')}>
    <HoverCard>
      <HoverCardTrigger asChild>
        <button type='button' aria-labelledby={'collaboration-step-' + id} aria-haspopup='dialog'
          aria-describedby={'collaboration-step-state-' + id}
          className='nodrag nopan pointer-events-auto absolute inset-0 cursor-pointer rounded-[inherit]'
          onClick={() => onInspect(index)} />
      </HoverCardTrigger>
      <HoverCardContent align='start'>
        <dl className='grid gap-2'>
          <div>
            <dt className='text-muted-foreground'>执行者</dt>
            <dd className='break-words'>{agent}</dd>
          </div>
          <div>
            <dt className='text-muted-foreground'>执行结果</dt>
            <dd className='mt-1'><StatusBadge tone={tone}>{state}</StatusBadge></dd>
          </div>
        </dl>
        {(step.error || step.output) && <p className='mt-2 line-clamp-4 whitespace-pre-wrap break-words'>{step.error || step.output}</p>}
      </HoverCardContent>
    </HoverCard>
    <NodeHeader>
      <div className='flex items-center gap-2'>
        <Icon aria-hidden='true' className={cn('size-4 shrink-0', color)} />
        <NodeTitle id={'collaboration-step-' + id} className='min-w-0 truncate'>{index + 1}. {step.title}</NodeTitle>
      </div>
      <span id={'collaboration-step-state-' + id} className='sr-only'>{state} · {agent}</span>
    </NodeHeader>
  </Node>
}

const nodeTypes = { step: RelationshipNode }

export function RelationshipGraph({ board, selectedAgent, onInspect }: {
  board: Board; selectedAgent: string | null; onInspect: (index: number) => void
}) {
  const parents = new Set(board.steps.map((step) => step.parent))
  const columns: number[] = []
  const columnSizes = new Map<number, number>()
  const edges: Edge[] = []
  const nodes = board.steps.map((step, index): StepNode => {
    const column = step.parent === null ? 0 : columns[step.parent] + 1
    columns.push(column)
    const row = columnSizes.get(column) ?? 0
    columnSizes.set(column, row + 1)
    if (step.parent !== null) edges.push({
      id: 'dependency-' + index, source: String(step.parent), target: String(index),
      markerEnd: { type: MarkerType.ArrowClosed },
    })
    return {
      id: String(index), type: 'step', position: { x: column * 312, y: row * 72 },
      data: {
        step, index, onInspect, highlighted: step.agent_id === selectedAgent,
        agent: board.candidate_names?.[step.agent_id] ?? board.definition.member_names[step.agent_id] ?? '成员已变更',
        hasChildren: parents.has(index),
        blocked: step.parent !== null && board.steps[step.parent]?.state !== 'completed',
      },
    }
  })

  return <div className='h-96 min-w-0' role='group' aria-label='任务规划流程图，箭头从前置步骤指向后续步骤'>
    <Canvas nodes={nodes} edges={edges} nodeTypes={nodeTypes} nodesDraggable={false} nodesConnectable={false}
      nodesFocusable={false} edgesFocusable={false} elementsSelectable={false} deleteKeyCode={null} panOnDrag
      panOnScroll={false} zoomOnScroll={false} selectionOnDrag={false} fitView={false} defaultViewport={{ x: 24, y: 24, zoom: 1 }} minZoom={0.1}>
      <Controls showInteractive={false} />
    </Canvas>
  </div>
}

export function CandidateRoster({ board, selectedAgent, onSelect }: {
  board: Board; selectedAgent: string | null; onSelect: (id: string | null) => void
}) {
  const { definition, steps } = board
  return <ul className='flex flex-col gap-2'>
    {Object.entries(board.candidate_names ?? definition.member_names).map(([id, name]) => {
      const assignments = steps.filter((step) => step.agent_id === id)
      const planning = board.phase === 'triage' && board.busy && id === definition.coordinator_id
      const running = assignments.filter((step) => step.state === 'running')
      const pending = assignments.filter((step) => step.state === 'pending' || step.state === 'queued')
      const waiting = pending.length > 0 && pending.every((step) => {
        const parent = step.parent === null ? undefined : steps[step.parent]
        return parent && parent.state !== 'completed' && parent.agent_id !== id
      })
      const status: { label: string; tone: StatusTone } = planning ? { label: '分解中', tone: 'info' }
        : running.length > 0 ? { label: '执行中', tone: 'info' }
        : waiting ? { label: '等待其他智能体', tone: 'warning' }
        : { label: '空闲', tone: 'neutral' }
      const current = planning ? '正在规划任务' : running.map((step) => step.title).join('、') || '—'
      const selected = selectedAgent === id
      return <li key={id}>
        <Item asChild size='sm' variant={selected ? 'muted' : 'outline'}>
          <button type='button' aria-pressed={selected} onClick={() => onSelect(selected ? null : id)}
            className='w-full cursor-pointer flex-nowrap text-start'>
            <span className='w-1/4 shrink-0 truncate font-medium' title={name}>{name}</span>
            <span className='min-w-0 flex-1 truncate text-muted-foreground' title={current}>{current}</span>
            <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
          </button>
        </Item>
      </li>
    })}
  </ul>
}

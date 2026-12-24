import { Controls, MarkerType, type Dimensions, type Edge, type Node as FlowNode, type NodeProps, type OnNodesChange } from '@xyflow/react'
import { useCallback, useState } from 'react'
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
  const state = step.status_label ?? (blocked && step.state === 'pending' ? '等待前置步骤' : label)
  return <Node handles={{ target: step.parent !== null, source: hasChildren }}
    className={cn('w-max min-w-36 max-w-72', highlighted && 'ring-2 ring-primary ring-offset-2')}>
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
    <NodeHeader className='min-w-0 rounded-md border-b-0'>
      <div className='flex items-center gap-2'>
        <Icon aria-hidden='true' className={cn('size-4 shrink-0', color)} />
        <NodeTitle id={'collaboration-step-' + id} className='min-w-0 whitespace-normal break-words text-sm leading-snug [overflow-wrap:anywhere]'>{index + 1}. {step.title}</NodeTitle>
      </div>
      <span id={'collaboration-step-state-' + id} className='sr-only'>{state} · {agent}</span>
    </NodeHeader>
  </Node>
}

const nodeTypes = { step: RelationshipNode }
const horizontalGap = 80
const verticalGap = 24
const initialSize = { width: 288, height: 52 }

function layoutSteps(steps: BoardStep[], sizes: Record<string, Dimensions>) {
  const columns: number[] = []
  const columnWidths: number[] = []
  const children: number[][] = steps.map(() => [])
  const roots: number[] = []
  const dimensions = steps.map((_, index) => sizes[String(index)] ?? initialSize)

  steps.forEach((step, index) => {
    const depth = step.parent === null ? 0 : columns[step.parent] + 1
    columns.push(depth)
    columnWidths[depth] = Math.max(columnWidths[depth] ?? 0, dimensions[index].width)
    if (step.parent === null) roots.push(index)
    else children[step.parent].push(index)
  })
  const columnStarts = columnWidths.map((_, depth) =>
    columnWidths.slice(0, depth).reduce((total, width) => total + width + horizontalGap, 0))
  const heights: number[] = []
  function subtreeHeight(index: number): number {
    const descendants = children[index]
    const childrenHeight = descendants.reduce((total, child) => total + subtreeHeight(child), 0) +
      Math.max(0, descendants.length - 1) * verticalGap
    return heights[index] = Math.max(dimensions[index].height, childrenHeight)
  }

  const positions = steps.map(() => ({ x: 0, y: 0 }))
  function place(index: number, top: number) {
    const descendants = children[index]
    const height = heights[index]
    positions[index] = {
      x: columnStarts[columns[index]] + (columnWidths[columns[index]] - dimensions[index].width) / 2,
      y: top + (height - dimensions[index].height) / 2,
    }
    const childrenHeight = descendants.reduce((total, child) => total + heights[child], 0) +
      Math.max(0, descendants.length - 1) * verticalGap
    let childTop = top + (height - childrenHeight) / 2
    for (const child of descendants) {
      place(child, childTop)
      childTop += heights[child] + verticalGap
    }
  }
  let top = 0
  for (const root of roots) {
    subtreeHeight(root)
    place(root, top)
    top += heights[root] + verticalGap
  }
  return { positions, children }
}

export function RelationshipGraph({ board, selectedAgent, onInspect }: {
  board: Pick<Board, 'steps' | 'candidate_names'> & { definition: Pick<Board['definition'], 'member_names'> }; selectedAgent: string | null; onInspect: (index: number) => void
}) {
  const [sizes, setSizes] = useState<Record<string, Dimensions>>({})
  const onNodesChange: OnNodesChange<StepNode> = useCallback(changes => {
    const measurements = changes.getByType('dimensions').filter(change => change.dimensions)
    if (!measurements.length) return
    setSizes(current => {
      const next = { ...current }
      for (const { id, dimensions } of measurements) {
        if (dimensions && (next[id]?.width !== dimensions.width || next[id]?.height !== dimensions.height)) {
          next[id] = dimensions
        }
      }
      return measurements.some(({ id }) => next[id] !== current[id]) ? next : current
    })
  }, [])
  const { positions, children } = layoutSteps(board.steps, sizes)
  const edges: Edge[] = []
  const nodes = board.steps.map((step, index): StepNode => {
    if (step.parent !== null) {
      const highlighted = selectedAgent !== null &&
        (step.agent_id === selectedAgent || board.steps[step.parent].agent_id === selectedAgent)
      // SVG strokes and marker fills must also work in Chrome 109.
      const color = highlighted ? '#0f172a' : '#64748b'
      edges.push({
        id: 'dependency-' + index, source: String(step.parent), target: String(index),
        type: 'smoothstep',
        style: { stroke: color, strokeWidth: highlighted ? 2.5 : 2 },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      })
    }
    return {
      id: String(index), type: 'step', position: positions[index], measured: sizes[String(index)],
      data: {
        step, index, onInspect, highlighted: step.agent_id === selectedAgent,
        agent: board.candidate_names?.[step.agent_id] ?? board.definition.member_names[step.agent_id] ?? '成员已变更',
        hasChildren: children[index].length > 0,
        blocked: step.blocked ?? (step.parent !== null && board.steps[step.parent]?.state !== 'completed'),
      },
    }
  })

  return <div className='h-96 min-w-0' role='group' aria-label='任务规划流程图，箭头从前置步骤指向后续步骤'>
    <Canvas nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange}
      nodesDraggable={false} nodesConnectable={false} proOptions={{ hideAttribution: true }}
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

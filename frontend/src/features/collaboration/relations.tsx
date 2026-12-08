import { Controls, MarkerType, type Edge, type Node as FlowNode, type NodeProps } from '@xyflow/react'
import { Canvas } from '@/components/ai-elements/canvas'
import { Node, NodeContent, NodeDescription, NodeHeader, NodeTitle } from '@/components/ai-elements/node'
import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import type { Board, BoardStep } from './api'

export const stepStates: Record<BoardStep['state'], { label: string; tone: StatusTone }> = {
  pending: { label: '待执行', tone: 'neutral' },
  queued: { label: '排队中', tone: 'warning' },
  running: { label: '执行中', tone: 'info' },
  paused: { label: '已暂停', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '失败', tone: 'danger' },
}

type StepNode = FlowNode<{
  step: BoardStep
  agent: string
  number: number
  hasChildren: boolean
}, 'step'>

function RelationshipNode({ data }: NodeProps<StepNode>) {
  const status = stepStates[data.step.state]
  return <Node handles={{ target: data.step.parent !== null, source: data.hasChildren }}>
    <NodeHeader>
      <NodeTitle className='truncate' title={data.step.title}>{data.number}. {data.step.title}</NodeTitle>
      <NodeDescription className='truncate'>{data.agent}</NodeDescription>
    </NodeHeader>
    <NodeContent><StatusBadge tone={status.tone}>{status.label}</StatusBadge></NodeContent>
  </Node>
}

const nodeTypes = { step: RelationshipNode }

export function RelationshipGraph({ board }: { board: Board }) {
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
      id: String(index), type: 'step', position: { x: column * 432, y: row * 144 },
      data: { step, number: index + 1, agent: board.candidate_names?.[step.agent_id] ?? board.definition.member_names[step.agent_id] ?? '成员已变更',
        hasChildren: parents.has(index) },
    }
  })

  return <div className='h-80 min-w-0' role='group' aria-label='协作关系图，箭头从前置步骤指向后续步骤'>
    <Canvas nodes={nodes} edges={edges} nodeTypes={nodeTypes} nodesDraggable={false} nodesConnectable={false}
      elementsSelectable={false} deleteKeyCode={null} panOnDrag panOnScroll={false} zoomOnScroll={false}
      selectionOnDrag={false} fitViewOptions={{ maxZoom: 1 }} minZoom={0.1}>
      <Controls showInteractive={false} />
    </Canvas>
  </div>
}

export function CandidateRoster({ board }: { board: Board }) {
  const { definition, steps } = board
  return <ul className='flex flex-wrap gap-2'>
    {Object.entries(board.candidate_names ?? definition.member_names).map(([id, name]) => {
      const assignments = steps.filter((step) => step.agent_id === id)
      const planning = board.phase === 'triage' && board.busy && id === definition.coordinator_id
      const running = assignments.filter((step) => step.state === 'running')
      const pending = assignments.filter((step) => step.state === 'pending' || step.state === 'queued')
      const completed = assignments.filter((step) => step.state === 'completed')
      const blockers = pending.flatMap((step) => {
        const parent = step.parent === null ? undefined : steps[step.parent]
        return parent && parent.state !== 'completed' && parent.agent_id !== id ? [parent] : []
      })
      const waiting = pending.length > 0 && blockers.length === pending.length
      const working = planning || running.length > 0
      const status = working ? { label: '工作中', tone: 'info' } as const
        : waiting ? { label: '等待其他智能体', tone: 'warning' } as const
        : { label: '空闲', tone: 'neutral' } as const
      const roles = [
        id === definition.coordinator_id ? '编排 Profile' : '',
        id === definition.executor_id ? '默认执行者' : '',
      ].filter(Boolean)
      return <li key={id} className='max-w-full'>
        <HoverCard>
          <HoverCardTrigger asChild>
            <Button variant='outline' type='button' className='max-w-full'>
              <span className='truncate'>{name}</span><StatusBadge tone={status.tone}>{status.label}</StatusBadge>
            </Button>
          </HoverCardTrigger>
          <HoverCardContent align='start' className='break-words'>
            <div className='flex flex-col gap-2 text-sm'>
              <p className='font-medium'>{name}</p>
              {roles.length > 0 && <p className='text-muted-foreground'>{roles.join(' · ')}</p>}
              {planning && <p>正在规划任务</p>}
              {running.map((step) => <p key={steps.indexOf(step)}>正在执行 · {step.title}</p>)}
              {[...new Set(blockers)].map((step) => <p key={steps.indexOf(step)}>
                等待 · {definition.member_names[step.agent_id] ?? '成员已变更'} · {step.title}
              </p>)}
              <p className='text-muted-foreground'>{assignments.length ? '已完成 ' + completed.length + '/' + assignments.length + ' 个步骤' : '暂无分配步骤'}</p>
            </div>
          </HoverCardContent>
        </HoverCard>
      </li>
    })}
  </ul>
}

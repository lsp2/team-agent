import { TerminalIcon } from 'lucide-react'
import type { ToolUIPart } from 'ai'
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from '@/components/ui/tool'
import {
  TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceIcon, TraceLine, TraceTitle,
} from '@/components/ui/trace'
import type { RunStep } from './api'

const verbs: Record<RunStep['status'], string> = {
  pending: '等待执行',
  running: '正在执行',
  completed: '已执行',
  failed: '执行失败',
  interrupted: '已中断',
}

const states: Record<RunStep['status'], ToolUIPart['state']> = {
  pending: 'input-streaming',
  running: 'input-available',
  completed: 'output-available',
  failed: 'output-error',
  interrupted: 'output-denied',
}

export function ToolStep({ step }: { step: RunStep }) {
  if (step.input !== undefined || step.output !== undefined) {
    const failed = step.status === 'failed'
    const output = step.output && (Object.keys(step.output).length || !step.detail) ? step.output : undefined
    const error = failed || step.status === 'interrupted'
    return (
      <Tool key={failed ? 'failed' : 'normal'} defaultOpen={failed}>
        <ToolHeader title={step.title} type={`tool-${step.name ?? step.id}`} state={states[step.status]} />
        <ToolContent>
          {step.name && <p className='px-4 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]'>{step.name}</p>}
          {step.input !== undefined && <ToolInput input={step.input} />}
          <ToolOutput output={output ?? (error ? undefined : step.detail)} errorText={error ? step.detail ?? undefined : undefined} />
        </ToolContent>
      </Tool>
    )
  }

  const status = step.status === 'failed' ? 'error'
    : step.status === 'running' ? 'running' : step.status === 'pending' ? 'pending' : undefined
  const line = (
    <TraceLine status={status}>
      <TraceIcon><TerminalIcon /></TraceIcon>
      <TraceTitle>{verbs[step.status]} {step.title}</TraceTitle>
    </TraceLine>
  )
  if (!step.detail) return <div>{line}</div>
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <p className='whitespace-pre-wrap [overflow-wrap:anywhere]'>{step.detail}</p>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

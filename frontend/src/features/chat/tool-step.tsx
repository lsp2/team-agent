import { TerminalIcon } from 'lucide-react'
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block'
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

export function ToolStep({ step }: { step: RunStep }) {
  const status = step.status === 'failed' ? 'error'
    : step.status === 'running' ? 'running' : step.status === 'pending' ? 'pending' : undefined
  const line = (
    <TraceLine status={status}>
      <TraceIcon><TerminalIcon /></TraceIcon>
      <TraceTitle>{verbs[step.status]} {step.title}</TraceTitle>
    </TraceLine>
  )
  const detail = [
    step.name,
    step.input === undefined ? undefined : '参数\n' + JSON.stringify(step.input, null, 2),
    step.detail || undefined,
    step.output && Object.keys(step.output).length ? '结果\n' + JSON.stringify(step.output, null, 2) : undefined,
  ].filter(Boolean).join('\n\n')
  if (!detail) return <div>{line}</div>

  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <CodeBlock size='sm'>
          <CodeBlockContent wrap className='max-h-64'>{detail}</CodeBlockContent>
        </CodeBlock>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

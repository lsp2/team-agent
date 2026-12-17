import { Brain, ListTodo, LoaderCircle } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceDescription, TraceIcon, TraceLine, TraceTitle,
} from '@/components/ui/trace'
import { type RunStep } from './api'

function ReasoningStep({ step }: { step: RunStep }) {
  const [open, setOpen] = useState<boolean>()
  const running = step.status === 'running'
  const duration = step.duration_ms === undefined ? undefined : Math.max(0.1, Math.round(step.duration_ms / 100) / 10)
  const line = (
    <TraceLine status={running ? 'running' : undefined}>
      <TraceIcon>
        {running ? <LoaderCircle className='animate-spin motion-reduce:animate-none' /> : <Brain />}
      </TraceIcon>
      <TraceTitle>
        {step.status === 'interrupted' ? '思考已中断' : step.detail_kind === 'summary' && !running ? '推理摘要' : step.title}
      </TraceTitle>
      {!running && duration !== undefined && <TraceDescription>{duration} 秒</TraceDescription>}
    </TraceLine>
  )
  if (!step.detail) return <div>{line}</div>
  return (
    <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <ScrollArea viewportClassName='max-h-64'>
          <p className='whitespace-pre-wrap break-words pe-3'>{step.detail}</p>
          {step.truncated && <p className='mt-2 text-xs'>已达到本轮思考过程展示上限。</p>}
        </ScrollArea>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

const ToolStep = lazy(() => import('./tool-step').then((module) => ({ default: module.ToolStep })))

export function RunTrace({ steps }: { steps: RunStep[] }) {
  if (!steps.length) return null
  const groups: RunStep[][] = []
  for (const step of steps) {
    const previous = groups[groups.length - 1]
    if (step.batch !== undefined && previous?.[0].batch === step.batch) previous.push(step)
    else groups.push([step])
  }

  return (
    <Trace aria-label='执行过程'>
      {groups.map((group) => {
        const first = group[0]
        if (first.kind === 'reasoning') return <ReasoningStep key={first.id} step={first} />
        if (group.length === 1) return <Suspense key={first.id} fallback={null}><ToolStep step={first} /></Suspense>
        const finished = group.filter((step) => step.status !== 'pending' && step.status !== 'running').length
        return (
          <TraceCollapsible key={first.id} defaultOpen>
            <TraceCollapsibleTrigger>
              <TraceLine status={finished < group.length ? 'running' : undefined}>
                <TraceIcon><ListTodo /></TraceIcon>
                <TraceTitle>工具队列</TraceTitle>
                <TraceDescription>{finished}/{group.length} 项已结束</TraceDescription>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
              <Trace>{group.map((step) => <Suspense key={step.id} fallback={null}><ToolStep step={step} /></Suspense>)}</Trace>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        )
      })}
    </Trace>
  )
}

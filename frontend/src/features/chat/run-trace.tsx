import { Brain, CircleAlert, FileSearch, LoaderCircle } from 'lucide-react'
import { useState } from 'react'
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

function ToolStep({ step }: { step: RunStep }) {
  const running = step.status === 'running'
  const failed = step.status === 'failed'
  const statusText = step.status === 'interrupted' ? '已中断' : failed ? '未完成' : running ? undefined : '已完成'
  const line = (
    <TraceLine status={running ? 'running' : failed ? 'error' : undefined}>
      <TraceIcon>
        {running ? <LoaderCircle className='animate-spin motion-reduce:animate-none' /> : failed ? <CircleAlert /> : <FileSearch />}
      </TraceIcon>
      <TraceTitle title={step.name}>{step.title}{step.name ? ' · ' + step.name : ''}</TraceTitle>
      {statusText && <TraceDescription>{statusText}</TraceDescription>}
    </TraceLine>
  )
  return step.detail ? (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent className='whitespace-pre-wrap'>{step.detail}</TraceCollapsibleContent>
    </TraceCollapsible>
  ) : <div>{line}</div>
}

export function RunTrace({ steps }: { steps: RunStep[] }) {
  if (!steps.length) return null
  return (
    <Trace aria-label='执行过程'>
      {steps.map((step) => step.kind === 'reasoning'
        ? <ReasoningStep key={step.id} step={step} />
        : <ToolStep key={step.id} step={step} />)}
    </Trace>
  )
}

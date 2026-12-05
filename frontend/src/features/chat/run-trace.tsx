import { Brain, CircleX, FileSearch, ListTodo, LoaderCircle } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Button } from '@/components/ui/button'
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

const CodeBlock = lazy(() => import('@/components/ai-elements/code-block').then((module) => ({ default: module.CodeBlock })))

const browserActions: Record<string, string> = {
  open: '打开网页', list: '列出网页', read: '读取网页', click: '点击', drag: '拖拽',
  select: '选取文本', copy: '复制', paste: '粘贴',
}

function ToolStep({ step, onOpenBrowser }: { step: RunStep; onOpenBrowser: (id: number) => void }) {
  const running = step.status === 'running'
  const failed = step.status === 'failed'
  const failure = failed ? step.detail : undefined
  const action = step.input?.action
  const operation = typeof action === 'string' ? browserActions[action] : undefined
  const title = operation ? step.title + ' · ' + operation : step.title
  const pending = step.status === 'pending'
  const tabId = step.input?.tab_id
  const statusText = step.status === 'interrupted' ? '已中断' : failed ? '未完成' : pending ? '等待执行' : running ? '执行中' : '已完成'
  const line = (
    <TraceLine status={running ? 'running' : failed ? 'error' : pending ? 'pending' : undefined}>
      <TraceIcon>
        {running ? <LoaderCircle className='animate-spin motion-reduce:animate-none' /> : failed ? <CircleX /> : <FileSearch />}
      </TraceIcon>
      <TraceTitle title={failure || step.name}>{failure ? '失败 · ' + failure : title}</TraceTitle>
      <TraceDescription>{statusText}{step.duration_ms !== undefined && ' · ' + (step.duration_ms / 1000).toFixed(1) + ' 秒'}</TraceDescription>
    </TraceLine>
  )
  if (!step.input && !step.detail && !step.name) return <div>{line}</div>
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent className='space-y-2'>
        {failure && <p className='whitespace-pre-wrap break-words text-destructive'>{failure}</p>}
        {step.name && <p>{title} <code>{step.name}</code></p>}
        {step.input && (
          <Suspense fallback={null}><CodeBlock code={JSON.stringify(step.input, null, 2)} language='json' /></Suspense>
        )}
        {!failed && step.detail && <p className='whitespace-pre-wrap break-words'>结果 {step.detail}</p>}
        {step.name === 'browser_action' && typeof tabId === 'number' && (
          <Button type='button' size='sm' variant='outline' onClick={() => onOpenBrowser(tabId)}>查看网页</Button>
        )}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

export function RunTrace({ steps, onOpenBrowser }: { steps: RunStep[]; onOpenBrowser: (id: number) => void }) {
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
        if (group.length === 1) return <ToolStep key={first.id} step={first} onOpenBrowser={onOpenBrowser} />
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
              <Trace>{group.map((step) => <ToolStep key={step.id} step={step} onOpenBrowser={onOpenBrowser} />)}</Trace>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        )
      })}
    </Trace>
  )
}

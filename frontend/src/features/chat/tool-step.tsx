import { CheckIcon, CircleXIcon, FlaskConicalIcon, MinusIcon, TerminalIcon } from 'lucide-react'
import { useState } from 'react'
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block'
import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceIcon, TraceLine, TraceTitle,
} from '@/components/ui/trace'
import type { RunStep } from './api'
import { display, operation, stackFrames, testCases, text, type TestCase } from './tool-output'

const verbs: Record<RunStep['status'], string> = {
  pending: '等待执行', running: '正在执行', completed: '已执行', failed: '执行失败', interrupted: '已中断',
}

function Output({ children, error = false }: { children: string; error?: boolean }) {
  if (!children) return null
  return <CodeBlock size='sm' variant={error ? 'destructive' : 'default'}>
    <CodeBlockContent wrap className='max-h-64'>{children}</CodeBlockContent>
  </CodeBlock>
}

function TestResults({ cases }: { cases: TestCase[] }) {
  return <Trace>{cases.map(({ status, name, detail }, index) => {
    const failed = status === 'failed'
    const Icon = failed ? CircleXIcon : status === 'passed' ? CheckIcon : MinusIcon
    const line = <TraceLine status={failed ? 'error' : undefined}>
      <TraceIcon><Icon /></TraceIcon>
      <TraceTitle>{name}{status === 'skipped' && ' · 已跳过'}</TraceTitle>
    </TraceLine>
    if (!detail) return <div key={index}>{line}</div>
    return <TraceCollapsible key={index} defaultOpen={failed}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent><Output error={failed}>{detail}</Output></TraceCollapsibleContent>
    </TraceCollapsible>
  })}</Trace>
}

function scriptFailed(step: RunStep) {
  return step.name === 'run_skill_script' && typeof step.output?.exit_code === 'number' && step.output.exit_code !== 0
}

function Details({ step, cases }: { step: RunStep; cases: TestCase[] }) {
  const output = step.output ?? {}
  const terminal = step.name === 'run_skill_script' || 'exit_code' in output
  const { stdout, stderr, exit_code, truncated, ...rest } = output
  const failed = step.status === 'failed' || step.status === 'interrupted' || scriptFailed(step)
  const stack = stackFrames(text(output.stack) || text(output.traceback) || text(stderr) || text(step.detail))
  const input = [step.name, step.input !== undefined && '参数\n' + display(step.input)].filter(Boolean).join('\n')
  const result = terminal ? rest : output
  const blocks = [
    failed && step.detail && step.detail !== '脚本退出码 ' + exit_code && '错误\n' + step.detail,
    !failed && step.detail && !operation(step).includes(step.detail) && step.detail,
    Object.keys(result).length > 0 && '结果\n' + display(result),
  ].filter(Boolean).join('\n\n')

  return <div className='flex min-w-0 flex-col gap-2'>
    {input && <Output>{input}</Output>}
    {cases.length > 0 && <TestResults cases={cases} />}
    {stack && <div className='max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs [overflow-wrap:anywhere]'>
      {stack.error && <p className='text-destructive'>{stack.error}</p>}
      <ol>{stack.frames.map((frame, index) => <li key={index}
        className={frame.includes('node_modules') ? undefined : 'text-foreground'}>{frame}</li>)}</ol>
    </div>}
    {terminal && <Output>{[
      stdout && display(stdout), stderr && 'stderr\n' + display(stderr),
      truncated === true && '…（已截断）', typeof exit_code === 'number' && '退出码 ' + exit_code,
    ].filter(Boolean).join('\n')}</Output>}
    {blocks && <Output error={failed}>{blocks}</Output>}
  </div>
}

export function ToolStep({ step }: { step: RunStep }) {
  const [open, setOpen] = useState<boolean>()
  const cases = testCases(step.output ?? {})
  const failures = cases.filter(item => item.status === 'failed').length
  const failed = step.status === 'failed' || failures > 0 || scriptFailed(step)
  const status = failed ? 'error' : step.status === 'running' || step.status === 'pending' ? step.status : undefined
  const Icon = cases.length ? FlaskConicalIcon : failed ? CircleXIcon : TerminalIcon
  const label = operation(step)
  const title = cases.length ? '运行 ' + cases.length + ' 项测试，' + failures + ' 项失败 · ' + label
    : verbs[failed ? 'failed' : step.status] + ' ' + label
  const line = <TraceLine status={status}>
    <TraceIcon><Icon /></TraceIcon>
    <TraceTitle title={title}>{title}</TraceTitle>
  </TraceLine>
  if (!step.detail && !step.name && step.input === undefined && !Object.keys(step.output ?? {}).length) {
    return <div>{line}</div>
  }
  return <TraceCollapsible open={open ?? failed} onOpenChange={setOpen}>
    <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
    <TraceCollapsibleContent><Details step={step} cases={cases} /></TraceCollapsibleContent>
  </TraceCollapsible>
}

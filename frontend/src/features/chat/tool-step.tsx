import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput, type ToolPart } from '@/components/ai-elements/tool'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { RunStep } from './api'

const states: Record<RunStep['status'], ToolPart['state']> = {
  pending: 'input-streaming',
  running: 'input-available',
  completed: 'output-available',
  failed: 'output-error',
  interrupted: 'output-denied',
}

export function ToolStep({ step }: { step: RunStep }) {
  const failed = step.status === 'failed'
  const output = step.output && Object.keys(step.output).length ? step.output : undefined
  return (
    <Tool>
      <ToolHeader type='dynamic-tool' toolName={step.name ?? step.title} title={step.title} state={states[step.status]} />
      <ToolContent>
        {step.name && <code>{step.name}</code>}
        <ScrollArea viewportClassName='max-h-80'>
          <div className='space-y-4'>
            {step.input !== undefined && <ToolInput input={step.input} />}
            <ToolOutput
              output={output ?? (failed ? undefined : step.detail)}
              errorText={failed ? step.detail ?? '工具执行失败' : undefined}
            />
          </div>
        </ScrollArea>
      </ToolContent>
    </Tool>
  )
}

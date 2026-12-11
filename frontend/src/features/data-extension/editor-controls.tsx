import { CircleAlert, Info } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import type { DataTool, Platform } from './catalog'
import { importFetch } from './import-fetch'
import { runStudioRequest, type StudioReply } from './studio-api'

export const errorText = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试'

export type Feedback = { message: string; error?: boolean }

export function InlineFeedback({ feedback }: { feedback?: Feedback }) {
  if (!feedback) return null
  const Icon = feedback.error ? CircleAlert : Info
  return (
    <Alert variant={feedback.error ? 'destructive' : 'default'} role={feedback.error ? 'alert' : 'status'}>
      <Icon aria-hidden='true' />
      <AlertDescription>{feedback.message}</AlertDescription>
    </Alert>
  )
}

export function FetchImport({ onImport }: { onImport: (value: ReturnType<typeof importFetch>) => string }) {
  const [code, setCode] = useState('')
  const [feedback, setFeedback] = useState<Feedback>()
  function apply() {
    try {
      const result = importFetch(code)
      setFeedback({ message: onImport(result) })
      setCode('')
    } catch (error) {
      setFeedback({ error: true, message: error instanceof SyntaxError
        ? '无法解析，请粘贴 Chrome DevTools 的 Copy as fetch 内容'
        : errorText(error) })
    }
  }
  return (
    <Field data-invalid={feedback?.error || undefined}>
      <FieldLabel htmlFor='data-fetch-import'>Copy as fetch</FieldLabel>
      <Textarea id='data-fetch-import' value={code} aria-invalid={feedback?.error || undefined}
        aria-describedby={feedback?.error ? 'data-fetch-error' : undefined}
        onChange={(event) => { setCode(event.target.value); setFeedback(undefined) }}
        autoComplete='off' spellCheck={false} maxLength={80_000} placeholder='粘贴 Chrome DevTools 复制的 fetch 请求' />
      {feedback?.error ? <FieldError id='data-fetch-error'>{feedback.message}</FieldError> : <InlineFeedback feedback={feedback} />}
      <div><Button type='button' variant='outline' disabled={!code.trim()} onClick={apply}>解析请求</Button></div>
    </Field>
  )
}

export function useSetup() {
  const pending = useRef<AbortController | undefined>(undefined)
  const [testing, setTesting] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()
  const [result, setResult] = useState<StudioReply>()
  useEffect(() => () => pending.current?.abort(), [])
  async function run(platform: Platform, tool?: DataTool, transform?: boolean, success?: string) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setResult(undefined)
    setFeedback(undefined)
    setTesting(true)
    try {
      const reply = await runStudioRequest(platform, controller.signal, tool, transform)
      setResult(reply)
      setFeedback(reply.error ? { error: true, message: reply.error } :
        { message: success || (tool ? '接口测试通过。' : '请在打开的 Chrome 页面完成登录。') })
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({ error: true, message: errorText(error) })
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        if (!controller.signal.aborted) setTesting(false)
      }
    }
  }
  function clear() {
    pending.current?.abort()
    pending.current = undefined
    setTesting(false)
    setResult(undefined)
    setFeedback(undefined)
  }
  return { run, testing, result, feedback, clear }
}

import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { Platform } from './catalog'
import { errorText, InlineFeedback, type Feedback } from './editor-controls'
import { connectPlatformBatch, type ConnectionStatus, type StudioReply } from './studio-api'

const formId = 'platform-batch-form'

export function PlatformBatch({ platforms, onConnected, onClose }: {
  platforms: Platform[]
  onConnected: (statuses: Record<string, ConnectionStatus>) => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()
  const [results, setResults] = useState<Record<string, StudioReply>>({})
  const pending = platforms.filter(({ id }) => results[id]?.status !== 'connected')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !pending.length) return
    const form = event.currentTarget
    const data = new FormData(form)
    const entries = pending.map((platform) => ({
      platform,
      credentials: {
        username: String(data.get(platform.id + '-user') ?? ''),
        password: String(data.get(platform.id + '-password') ?? ''),
        code: String(data.get(platform.id + '-code') ?? ''),
      },
    }))
    if (entries.some(({ credentials }) => !credentials.username.trim() || !credentials.password)) return
    form.reset()
    setBusy(true)
    setFeedback(undefined)
    try {
      const reply = await connectPlatformBatch(entries)
      setResults((current) => ({ ...current, ...reply }))
      const statuses = Object.fromEntries(Object.entries(reply).flatMap(([id, entry]) =>
        entry.status ? [[id, { status: entry.status, verified: entry.verified }]] : [],
      ))
      onConnected(statuses)
    } catch (error) {
      setFeedback({ message: errorText(error), error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className='max-h-[85vh] grid-rows-[auto_minmax(0,1fr)_auto]'>
        <DialogHeader>
          <DialogTitle>一键登录</DialogTitle>
          <DialogDescription>填写各平台的个人账号和密码，一次提交。已连接的平台无需重新输入。</DialogDescription>
        </DialogHeader>
        <ScrollArea className='min-h-0' viewportClassName='p-1.5'>
          <form id={formId} onSubmit={(event) => void submit(event)}>
            <FieldGroup>
              {platforms.map((platform) => {
                const { id, api_login: api } = platform
                const result = results[id]
                return <FieldSet key={id}>
                  <FieldLegend>{platform.name}</FieldLegend>
                  {result?.status === 'connected' ? <FieldDescription>已连接</FieldDescription> : <>
                    <FieldDescription>{api?.url}{api?.url.startsWith('http:') && '（未经加密的 HTTP）'}</FieldDescription>
                    <div className='grid gap-4 sm:grid-cols-2'>
                      <Field><FieldLabel htmlFor={id + '-user'}>账号</FieldLabel>
                        <Input id={id + '-user'} name={id + '-user'} autoComplete='off' maxLength={300} required disabled={busy} /></Field>
                      <Field><FieldLabel htmlFor={id + '-password'}>密码</FieldLabel>
                        <Input id={id + '-password'} name={id + '-password'} type='password' autoComplete='off' maxLength={1024} required disabled={busy} /></Field>
                    </div>
                    {api?.code_field && <Field><FieldLabel htmlFor={id + '-code'}>一次性验证码</FieldLabel>
                      <Input id={id + '-code'} name={id + '-code'} autoComplete='one-time-code' maxLength={256} disabled={busy} /></Field>}
                    {result?.error && <InlineFeedback feedback={{ message: result.error, error: true }} />}
                  </>}
                </FieldSet>
              })}
              {!platforms.length && <p className='text-sm text-muted-foreground'>当前没有需要输入账号密码的平台。</p>}
              <InlineFeedback feedback={feedback} />
            </FieldGroup>
          </form>
        </ScrollArea>
        <DialogFooter>
          {pending.length ? <Button type='submit' form={formId} disabled={busy}>{busy ? '正在登录并验证…' : '登录并验证'}</Button>
            : <Button type='button' onClick={onClose}>完成</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { Platform } from './catalog'
import { errorText, InlineFeedback, type Feedback } from './editor-controls'
import { connectPlatform, runStudioRequest, type ConnectionStatus } from './studio-api'

const loginForm = 'platform-connection-form'

export function PlatformConnection({ platform, status, onStatus, onClose }: {
  platform: Platform
  status?: ConnectionStatus
  onStatus: (value: ConnectionStatus) => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()
  const api = platform.api_login

  async function verify(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (busy) return
    const values = event && api ? new FormData(event.currentTarget) : undefined
    const credentials = values ? {
      username: String(values.get('username') ?? ''),
      password: String(values.get('password') ?? ''),
      code: String(values.get('code') ?? ''),
    } : undefined
    event?.currentTarget.reset()
    setBusy(true)
    setFeedback(undefined)
    try {
      const reply = await connectPlatform(platform, credentials)
      if (reply.status) onStatus({ status: reply.status, verified: reply.verified })
      if (reply.status === 'connected') onClose()
      else setFeedback({ error: !reply.opened, message: reply.error ?? '平台连接未完成' })
    } catch (error) {
      setFeedback({ error: true, message: errorText(error) })
    } finally {
      setBusy(false)
    }
  }

  async function openLogin() {
    if (busy) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const reply = await runStudioRequest(platform, new AbortController().signal)
      if (reply.error) throw new Error(reply.error)
      setFeedback({ message: '已打开目标网页。完成登录后可返回扩展继续。' })
    } catch (error) {
      setFeedback({ error: true, message: errorText(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>连接 {platform.name}</DialogTitle>
          <DialogDescription>
            {api ? '使用你的平台账号连接。登录后会调用验证接口确认访问是否成功。'
              : '登录目标网页后，验证当前浏览器会话能否访问平台接口。'}
          </DialogDescription>
        </DialogHeader>
        {api && (
          <form id={loginForm} className='grid gap-4' onSubmit={(event) => void verify(event)}>
            <Field><FieldLabel htmlFor='platform-connect-user'>账号</FieldLabel>
              <Input id='platform-connect-user' name='username' autoComplete='off' required maxLength={300} disabled={busy} />
            </Field>
            <Field><FieldLabel htmlFor='platform-connect-password'>密码</FieldLabel>
              <Input id='platform-connect-password' name='password' type='password' autoComplete='off' required maxLength={1024} disabled={busy} />
              <FieldDescription>仅用于本次登录，提交地址为 {api.url}。{api.url.startsWith('http:') && '该地址使用未加密的 HTTP。'}</FieldDescription>
            </Field>
            {api.code_field && <Field><FieldLabel htmlFor='platform-connect-code'>一次性验证码</FieldLabel>
              <Input id='platform-connect-code' name='code' autoComplete='one-time-code' maxLength={256} disabled={busy} />
            </Field>}
          </form>
        )}
        <InlineFeedback feedback={feedback} />
        <DialogFooter className='flex-wrap gap-y-2'>
          <Button type='button' variant='outline' disabled={busy} onClick={() => void openLogin()}>打开登录页</Button>
          {api && (!api.token_pointer || status?.verified) && <Button type='button' variant='outline' disabled={busy}
            onClick={() => void verify()}>验证现有会话</Button>}
          {api ? <Button type='submit' form={loginForm} disabled={busy}>登录并验证</Button> :
            <Button type='button' disabled={busy || !(platform.probe || platform.probe_url)} onClick={() => void verify()}>验证会话</Button>}
        </DialogFooter>
        {busy && <p role='status' className='text-sm text-muted-foreground'>正在处理连接…</p>}
      </DialogContent>
    </Dialog>
  )
}

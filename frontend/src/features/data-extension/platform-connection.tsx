import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FieldDescription } from '@/components/ui/field'
import { LoginInputs, readLoginInputs } from './login-inputs'
import type { Catalog, Platform } from './catalog'
import { errorText, InlineFeedback, type Feedback } from './editor-controls'
import { connectPlatform, runStudioRequest, type ConnectionStatus } from './studio-api'

const loginForm = 'platform-connection-form'

export function PlatformConnection({ platform, status, onStatus, onClose, catalog }: {
  platform: Platform
  catalog?: Catalog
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
    const credentials = event && api ? readLoginInputs(new FormData(event.currentTarget), api, 'platform-connect-') : undefined
    event?.currentTarget.reset()
    setBusy(true)
    setFeedback(undefined)
    try {
      const reply = await connectPlatform(platform, credentials, catalog)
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
            <FieldDescription>仅用于本次登录，提交地址为 {api.url}。{api.url.startsWith('http:') && '该地址使用未加密的 HTTP。'}</FieldDescription>
            <LoginInputs api={api} prefix='platform-connect-' disabled={busy} />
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

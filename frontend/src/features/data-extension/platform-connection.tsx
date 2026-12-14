import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { LoginInputs, readLoginInputs } from './login-inputs'
import type { Catalog, Platform } from './catalog'
import { errorText, InlineFeedback, type Feedback } from './editor-controls'
import { connectPlatform, runStudioRequest, type ConnectionStatus, type StudioReply } from './studio-api'

const loginForm = 'platform-connection-form'

export function PlatformConnection({ scopeKey, platform, status, onStatus, onClose, catalog, initialReply }: {
  scopeKey?: string
  platform: Platform
  catalog?: Catalog
  status?: ConnectionStatus
  initialReply?: StudioReply
  onStatus: (value: ConnectionStatus) => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | undefined>(initialReply?.error ? { error: !initialReply.needsOneTime, message: initialReply.error } : undefined)
  const api = platform.api_login
  const [showLogin, setShowLogin] = useState(!!initialReply || (!status?.verified && !status?.remembered))
  const [onlyOneTime, setOnlyOneTime] = useState(initialReply?.needsOneTime === true)
  const [remember, setRemember] = useState(!!(initialReply?.remembered ?? status?.remembered))

  async function verify(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (busy) return
    const credentials = event && api ? readLoginInputs(new FormData(event.currentTarget), api, 'platform-connect-', onlyOneTime) : undefined
    event?.currentTarget.reset()
    setBusy(true)
    setFeedback(undefined)
    try {
      const reply = await connectPlatform(platform, credentials, catalog,
        credentials && api ? remember : undefined, scopeKey)
      if (reply.status) onStatus({ status: reply.status, verified: reply.verified, remembered: reply.remembered })
      if (reply.status === 'connected' && !reply.notice) onClose()
      else {
        if (api && reply.status !== 'connected') {
          setShowLogin(true)
          setOnlyOneTime(reply.needsOneTime === true)
        }
        setFeedback({ error: !reply.opened && !reply.notice, message: reply.notice ?? reply.error ?? '平台连接未完成' })
      }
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
        {api && showLogin && (
          <form id={loginForm} className='grid gap-4' onSubmit={(event) => void verify(event)}>
            <FieldDescription>登录信息将提交至 {api.url}。{api.url.startsWith('http:') && '该地址使用未加密的 HTTP。'}</FieldDescription>
            <LoginInputs api={api} prefix='platform-connect-' disabled={busy} onlyOneTime={onlyOneTime} />
            {!onlyOneTime && <Field orientation='horizontal'>
              <Checkbox id='remember-data-session' checked={remember} disabled={busy}
                onCheckedChange={(checked) => setRemember(checked === true)} />
              <div><FieldLabel htmlFor='remember-data-session'>记住登录信息</FieldLabel>
                <FieldDescription>登录成功后加密保存在此浏览器。下次连接时可自动重新登录。</FieldDescription></div>
            </Field>}
          </form>
        )}
        <InlineFeedback feedback={feedback} />
        <DialogFooter className='flex-wrap gap-y-2'>
          <Button type='button' variant='outline' disabled={busy} onClick={() => void openLogin()}>打开登录页</Button>
          {api && (!showLogin || onlyOneTime) && <Button type='button' variant='outline' disabled={busy}
            onClick={() => { setShowLogin(true); setOnlyOneTime(false) }}>手动登录</Button>}
          {api && showLogin && !api.token_pointer && <Button type='button' variant='outline' disabled={busy}
            onClick={() => void verify()}>验证现有会话</Button>}
          {api ? showLogin ? <Button type='submit' form={loginForm} disabled={busy}>登录并验证</Button>
            : <Button type='button' disabled={busy} onClick={() => void verify()}>连接</Button> :
            <Button type='button' disabled={busy || !(platform.probe || platform.probe_url)} onClick={() => void verify()}>验证会话</Button>}
        </DialogFooter>
        {busy && <p role='status' className='text-sm text-muted-foreground'>正在处理连接…</p>}
      </DialogContent>
    </Dialog>
  )
}

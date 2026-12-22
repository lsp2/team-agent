import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, type ReactNode, useId, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { useAppName } from '@/context/app-name'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { identitySessionKey, type IdentitySession, signIn, signOut, useIdentitySession } from './session'

type RememberedAccount = { department_code: string; username: string }

const rememberedAccountKey = 'identity.remembered-account'

function readRememberedAccount(): RememberedAccount | null {
  try {
    const account = JSON.parse(localStorage.getItem(rememberedAccountKey) ?? 'null')
    if (typeof account?.department_code === 'string' && account.department_code.length > 0 && account.department_code.length <= 64 &&
        typeof account.username === 'string' && account.username.length > 0 && account.username.length <= 254) {
      return { department_code: account.department_code, username: account.username }
    }
  } catch {
    // Missing browser storage or invalid saved data should not block login.
  }
  return null
}

function saveRememberedAccount(account: RememberedAccount | null) {
  try {
    if (account) localStorage.setItem(rememberedAccountKey, JSON.stringify(account))
    else localStorage.removeItem(rememberedAccountKey)
  } catch {
    // Login still works when browser storage is unavailable.
  }
}

function LoginForm() {
  const fieldsId = useId()
  const appName = useAppName()
  const [rememberedAccount] = useState(readRememberedAccount)
  const [rememberAccount, setRememberAccount] = useState(rememberedAccount !== null)
  const queryClient = useQueryClient()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const credentials = {
      department_code: String(fields.get('department_code') ?? '').trim(),
      username: String(fields.get('username') ?? '').trim(),
      password: String(fields.get('password') ?? ''),
    }
    setPending(true)
    setError('')
    try {
      const session = await signIn(credentials)
      saveRememberedAccount(rememberAccount ? { department_code: credentials.department_code, username: credentials.username } : null)
      await queryClient.cancelQueries()
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'identity' })
      queryClient.setQueryData(identitySessionKey, session)
    } catch (error) {
      setError(error instanceof Error ? error.message : '登录失败，请稍后重试')
    } finally {
      setPending(false)
    }
  }

  return (
    <main className="login-backdrop relative isolate flex min-h-screen min-h-dvh flex-col overflow-hidden px-5 py-6 text-foreground sm:px-10 sm:py-8">
      <header className="relative flex items-center gap-3">
        <img src="/favicon.svg" alt="" className="size-9 shrink-0" />
        <span className="text-base font-semibold tracking-tight">{appName}</span>
      </header>
      <div className="relative grid flex-1 place-items-center py-10">
        <Card className="w-full max-w-sm" aria-labelledby={fieldsId + '-title'}>
          <CardHeader>
            <h1 id={fieldsId + '-title'} className="text-2xl font-semibold tracking-tight">登录</h1>
          </CardHeader>
          <CardContent>
            <form className="space-y-5" onSubmit={submit} aria-busy={pending}>
              <fieldset className="space-y-4" disabled={pending}>
                <div className="space-y-2">
                  <Label htmlFor={fieldsId + '-department-code'}>部门编号</Label>
                  <Input id={fieldsId + '-department-code'} name="department_code" defaultValue={rememberedAccount?.department_code} autoCapitalize="none" spellCheck={false} required maxLength={64} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor={fieldsId + '-user'}>用户名</Label>
                  <Input id={fieldsId + '-user'} name="username" defaultValue={rememberedAccount?.username} autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={254} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor={fieldsId + '-password'}>密码</Label>
                  <Input id={fieldsId + '-password'} name="password" type="password" autoComplete="current-password" required maxLength={256} />
                </div>
                <Field orientation="horizontal" className="gap-2">
                  <Checkbox id={fieldsId + '-remember'} checked={rememberAccount} disabled={pending}
                    onCheckedChange={(checked) => {
                      setRememberAccount(checked === true)
                      if (checked !== true) saveRememberedAccount(null)
                    }} />
                  <FieldLabel htmlFor={fieldsId + '-remember'}>记住登录账号</FieldLabel>
                </Field>
              </fieldset>
              {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
              <Button type="submit" className="w-full" disabled={pending}>{pending ? '正在登录…' : '登录'}</Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  )
}

export function SessionGate({ children }: { children: (session: IdentitySession) => ReactNode }) {
  const session = useIdentitySession()
  if (session.isPending) {
    return <main className="grid min-h-dvh place-items-center" role="status">正在检查登录状态…</main>
  }
  if (session.isError) {
    return (
      <main className="grid min-h-dvh place-items-center">
        <div className="space-y-4 text-center">
          <p role="alert">无法检查登录状态</p>
          <Button variant="outline" onClick={() => void session.refetch()}>重试</Button>
        </div>
      </main>
    )
  }
  return session.data ? children(session.data) : <LoginForm />
}

export function useSignOut(sessionClient: QueryClient) {
  const [pending, setPending] = useState(false)

  async function logout() {
    setPending(true)
    try {
      await signOut()
      await sessionClient.cancelQueries()
      sessionClient.setQueryData(identitySessionKey, null)
      sessionClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'identity' })
    } catch {
      toast.error('退出失败，请重试')
    } finally {
      setPending(false)
    }
  }

  return { logout, pending }
}

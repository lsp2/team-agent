import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, type ReactNode, useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { identitySessionKey, type IdentitySession, signIn, signOut, useIdentitySession } from './session'

function LoginForm() {
  const fieldsId = useId()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const credentials = {
      tenant_id: String(fields.get('tenant') ?? '').trim(),
      username: String(fields.get('username') ?? '').trim(),
      password: String(fields.get('password') ?? ''),
    }
    setPending(true)
    setError('')
    try {
      const session = await signIn(credentials)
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
    <main className="grid min-h-dvh place-items-center bg-background px-5 py-10 text-foreground">
      <section className="w-full max-w-sm rounded-xl border bg-card p-7" aria-labelledby={fieldsId + '-title'}>
        <h1 id={fieldsId + '-title'} className="mb-7 text-xl font-semibold">登录智能体工作台</h1>
        <form className="space-y-5" onSubmit={submit} aria-busy={pending}>
          <fieldset className="space-y-4" disabled={pending}>
            <div className="space-y-2">
              <Label htmlFor={fieldsId + '-tenant'}>租户标识</Label>
              <Input id={fieldsId + '-tenant'} name="tenant" autoCapitalize="none" spellCheck={false} required maxLength={64} />
            </div>
            <div className="space-y-2">
              <Label htmlFor={fieldsId + '-user'}>邮箱或用户名</Label>
              <Input id={fieldsId + '-user'} name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={254} />
            </div>
            <div className="space-y-2">
              <Label htmlFor={fieldsId + '-password'}>密码</Label>
              <Input id={fieldsId + '-password'} name="password" type="password" autoComplete="current-password" required maxLength={256} />
            </div>
          </fieldset>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <Button type="submit" className="w-full" disabled={pending}>{pending ? '正在登录…' : '登录'}</Button>
        </form>
      </section>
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

export function SignOutButton({ sessionClient }: { sessionClient?: QueryClient }) {
  const nearestClient = useQueryClient()
  const queryClient = sessionClient ?? nearestClient
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function logout() {
    setPending(true)
    setError('')
    try {
      await signOut()
      await queryClient.cancelQueries()
      queryClient.setQueryData(identitySessionKey, null)
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'identity' })
    } catch {
      setError('退出失败，请重试')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex items-center gap-2">
      {error && <span className="text-sm text-destructive" role="alert">{error}</span>}
      <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => void logout()}>
        {pending ? '正在退出…' : '退出登录'}
      </Button>
    </div>
  )
}

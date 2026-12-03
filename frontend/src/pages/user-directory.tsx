import { TableFilter, TableRefresh } from '@/components/table-filter'
import { StatusBadge } from '@/components/status-badge'
import { UsernameAvatar } from '@/components/username-avatar'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useId, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { RequiredMark } from '@/components/required-mark'
import { governanceRequest as request, roleLabel, roleOptionsKey as roleKey, rolesKey, usersKey } from '@/features/identity/governance'
import { type IdentitySession, identitySessionKey } from '@/features/identity/session'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ScrollArea } from '@/components/ui/scroll-area'

const path = '/api/v1/governance/users'
const columns = ['显示名', '邮箱或用户名', '角色', '状态', '操作']

type DirectoryUser = {
  id: string
  username: string
  display_name: string
  role: string
  enabled: boolean
  can_edit: boolean
  can_delete: boolean
}

type DirectoryPage = { items: DirectoryUser[]; next_cursor: string | null }

type Editor = { kind: 'create' } | { kind: 'edit' | 'status'; user: DirectoryUser }

export function UserDirectoryPage({ session, sessionClient }: {
  session: IdentitySession
  sessionClient: QueryClient
}) {
  const queryClient = useQueryClient()
  const [role, setRole] = useState('all')
  const [enabled, setEnabled] = useState('all')
  const [cursors, setCursors] = useState([''])
  const cursor = cursors[cursors.length - 1]
  const [removing, setRemoving] = useState<DirectoryUser>()
  const createButton = useRef<HTMLButtonElement>(null)
  const [editor, setEditor] = useState<Editor>()
  const directory = useQuery({
    queryKey: [...usersKey, cursor, role, enabled],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams()
      if (cursor) params.set('after', cursor)
      if (role !== 'all') params.set('role', role.slice('role:'.length))
      if (enabled !== 'all') params.set('enabled', String(enabled === 'enabled'))
      return request<DirectoryPage>(sessionClient, path + '?' + params, { signal })
    },
  })
  const roles = useQuery({
    queryKey: roleKey,
    queryFn: ({ signal }) => request<{ items: string[] }>(sessionClient, path + '/role-options', { signal }),
  })
  const filterRoles = useQuery({
    queryKey: [...roleKey, 'all'],
    queryFn: ({ signal }) => request<{ items: string[] }>(sessionClient, path + '/role-options?assignable=false', { signal }),
  })
  const roleOptions = Object.fromEntries((filterRoles.data?.items ?? []).map(slug => ['role:' + slug, roleLabel(slug)]))
  const users = directory.data?.items ?? []
  const assignableRoles = roles.data?.items ?? []
  const failure = directory.error ?? roles.error ?? filterRoles.error
  const ready = !directory.isPending && !roles.isPending && !failure

  async function save(payload: object, user?: DirectoryUser) {
    const updated = await request<DirectoryUser>(sessionClient, user ? path + '/' + user.id : path, {
      method: user ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    await queryClient.invalidateQueries({ queryKey: usersKey })
    if (updated.id === session.user_id)
      void sessionClient.invalidateQueries({ queryKey: identitySessionKey })
    setEditor(undefined)
    toast.success(!user ? '已新建用户' :
      'enabled' in payload ? (updated.enabled ? '已启用账号' : '已停用账号') : '已保存用户')
    void queryClient.invalidateQueries({ queryKey: rolesKey })
  }

  async function remove(user: DirectoryUser) {
    await request<void>(sessionClient, path + '/' + user.id, { method: 'DELETE' })
    if (cursor && users.length === 1) changePage()
    void queryClient.invalidateQueries({ queryKey: rolesKey })
    await queryClient.invalidateQueries({ queryKey: usersKey })
    toast.success('已删除用户')
  }

  function changePage(next?: string) {
    setCursors((history) => next ? [...history, next] : history.slice(0, -1))
  }

  function refresh() {
    void directory.refetch()
    void roles.refetch()
    void filterRoles.refetch()
  }

  return (
    <section className='flex min-w-0 flex-col gap-4' aria-labelledby='user-directory-title'>
      <div className='flex flex-wrap items-center justify-between gap-3 border-b pb-3'>
        <div>
          <h2 id='user-directory-title' className='text-sm font-semibold'>用户目录</h2>
          <p className='mt-1 text-xs text-muted-foreground'>当前租户 {session.tenant_id}</p>
        </div>
        <div className='flex items-center gap-2'>
          <Button ref={createButton} size='sm' disabled={!ready || !assignableRoles.length} onClick={() => setEditor({ kind: 'create' })}>
            <Plus /> 新建用户
          </Button>
        </div>
      </div>

      <div className='flex flex-wrap items-center gap-2'>
        <TableFilter label='用户角色' allLabel='全部角色' options={roleOptions} value={role}
          onChange={value => { setRole(value); setCursors(['']) }} />
        <TableFilter label='账号状态' allLabel='全部状态' options={{ enabled: '已启用', disabled: '已停用' }} value={enabled}
          onChange={value => { setEnabled(value); setCursors(['']) }} />
        <TableRefresh busy={directory.isFetching || roles.isFetching || filterRoles.isFetching} refresh={refresh} />
      </div>

      {failure && <Alert variant='destructive'><AlertDescription>{failure.message}</AlertDescription></Alert>}
      {(directory.isPending || roles.isPending) && <p role='status' className='text-sm text-muted-foreground'>正在加载用户目录…</p>}
      {ready && users.length > 0 && (
        <Table aria-label='用户目录'>
          <TableHeader><TableRow>
            {columns.map((column) => <TableHead key={column} className={column === '操作' ? 'text-right' : undefined}>{column}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>
            {users.map((user) => (
              <TableRow key={user.id}>
                <TableCell className='min-w-28 font-medium'>
                  <div className='flex items-center gap-2'>
                    <UsernameAvatar username={user.username} />
                    <span className='min-w-0 break-words'>{user.display_name}</span>
                  </div>
                </TableCell>
                <TableCell className='min-w-32 break-all'>{user.username}</TableCell>
                <TableCell className='max-w-40 break-all'>{roleLabel(user.role)}</TableCell>
                <TableCell><StatusBadge tone={user.enabled ? 'success' : 'neutral'}>{user.enabled ? '已启用' : '已停用'}</StatusBadge></TableCell>
                <TableCell>
                  <div className='flex justify-end gap-1 whitespace-nowrap'>
                    {user.can_edit && <Button variant='outline' size='sm' aria-label={'编辑用户 ' + user.display_name}
                      onClick={() => setEditor({ kind: 'edit', user })}>编辑</Button>}
                    {user.can_edit && user.id !== session.user_id && (
                      <Button variant='outline' size='sm' aria-label={(user.enabled ? '停用 ' : '启用 ') + user.display_name}
                        onClick={() => setEditor({ kind: 'status', user })}>{user.enabled ? '停用' : '启用'}</Button>
                    )}
                    {user.can_delete && <Button variant='destructive' size='sm'
                      aria-label={'删除用户 ' + user.display_name} onClick={() => setRemoving(user)}>删除</Button>}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {ready && users.length === 0 && (
        <p className='text-sm text-muted-foreground'>{role !== 'all' || enabled !== 'all' ? '当前筛选下暂无用户' : cursor ? '此页暂无用户' : '当前租户暂无用户'}</p>
      )}
      {(cursor || directory.data?.next_cursor) && (
        <nav className='flex items-center justify-end gap-2' aria-label='用户目录分页'>
          <Button variant='outline' size='sm' disabled={!cursor} onClick={() => changePage()}>上一页</Button>
          <span className='text-xs text-muted-foreground' aria-live='polite'>第 {cursors.length} 页</span>
          <Button variant='outline' size='sm' disabled={!directory.data?.next_cursor}
            onClick={() => { if (directory.data?.next_cursor) changePage(directory.data.next_cursor) }}>
            下一页
          </Button>
        </nav>
      )}
      {removing && <DeleteConfirmation title='删除用户' name={removing.display_name + '（' + removing.username + '）'}
        consequence='此账号的会话将立即失效，已有业务资料会保留。'
        close={() => setRemoving(undefined)} remove={() => remove(removing)} restoreFocus={() => createButton.current?.focus()} />}
      {editor && <UserDialog editor={editor} roles={assignableRoles} ownId={session.user_id}
        close={() => setEditor(undefined)} save={save} />}
    </section>
  )
}

function UserDialog({ editor, roles, ownId, close, save }: {
  editor: Editor
  roles: string[]
  ownId: string
  close: () => void
  save: (payload: object, user?: DirectoryUser) => Promise<void>
}) {
  const [trigger] = useState(() => document.activeElement)
  const fields = useId()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const user = editor.kind === 'create' ? undefined : editor.user
  const statusChange = editor.kind === 'status'
  const statusAction = user?.enabled ? '停用账号' : '启用账号'
  const title = statusChange ? statusAction : user ? '编辑用户' : '新建用户'
  const ownAccount = user?.id === ownId

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const username = String(data.get('username') ?? '').trim()
    const displayName = String(data.get('display_name') ?? '').trim()
    const role = data.get('role')
    const payload = statusChange ? { enabled: !user?.enabled } : {
      ...(!user || user.username !== username ? { username } : {}),
      ...(!user || user.display_name !== displayName ? { display_name: displayName } : {}),
      ...(!ownAccount && (!user || user.role !== role) ? { role } : {}),
      ...(user ? {} : { password: data.get('password') }),
    }
    setPending(true)
    setError('')
    try {
      await save(payload, user)
    } catch (failure) {
      if (!user) {
        const password = form.elements.namedItem('password') as HTMLInputElement | null
        if (password) password.value = ''
      }
      setError(failure instanceof Error ? failure.message : '保存失败，请重试')
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) close() }}>
      <DialogContent showCloseButton={false} className='flex max-h-[calc(100dvh-2rem)] flex-col' onCloseAutoFocus={(event) => {
        event.preventDefault()
        if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
      }}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {statusChange
              ? user?.enabled
                ? '停用后，' + user.display_name + ' 的现有会话将立即失效。'
                : '启用后，' + user?.display_name + ' 可重新登录当前租户。'
              : user ? '更新登录标识、显示名及角色。' : '设置当前租户用户的登录标识、初始密码及角色。'}
          </DialogDescription>
        </DialogHeader>
        <form id={fields + '-form'} className='flex min-h-0 flex-1 flex-col gap-4' onSubmit={submit} aria-busy={pending}>
          {!statusChange && (
            <ScrollArea className='pr-3' viewportClassName='!h-auto max-h-[calc(100dvh-12rem)] p-1.5'><fieldset disabled={pending} className='space-y-4'>
              <Field className='gap-2'>
                <FieldLabel htmlFor={fields + '-username'} className='gap-0'>邮箱或用户名<RequiredMark /></FieldLabel>
                <Input id={fields + '-username'} name='username' defaultValue={user?.username}
                  autoComplete='off' autoCapitalize='none' spellCheck={false} maxLength={254} pattern='.*\S.*' required />
              </Field>
              <Field className='gap-2'>
                <FieldLabel htmlFor={fields + '-display'} className='gap-0'>显示名<RequiredMark /></FieldLabel>
                <Input id={fields + '-display'} name='display_name' defaultValue={user?.display_name} maxLength={128} pattern='.*\S.*' required />
              </Field>
              {!user && <Field className='gap-2'>
                <FieldLabel htmlFor={fields + '-password'} className='gap-0'>初始密码<RequiredMark /></FieldLabel>
                <Input id={fields + '-password'} name='password' type='password' autoComplete='new-password'
                  aria-describedby={fields + '-password-hint'} minLength={8} maxLength={256} required />
                <FieldDescription id={fields + '-password-hint'}>至少 8 个字符</FieldDescription>
              </Field>}
              <Field className='gap-2'>
                <FieldLabel htmlFor={fields + '-role'} className='gap-0'>角色{!ownAccount && <RequiredMark />}</FieldLabel>
                <Select defaultValue={user?.role ?? ''} name='role' disabled={pending || ownAccount} required={!ownAccount}>
                  <SelectTrigger id={fields + '-role'} className='w-full'><SelectValue placeholder='请选择角色' /></SelectTrigger>
                  <SelectContent>
                    {roles.map((role) => <SelectItem key={role} value={role}>{roleLabel(role)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            </fieldset></ScrollArea>
          )}
          {error && <p className='text-sm text-destructive' role='alert'>{error}</p>}
        </form>
        <DialogFooter className='shrink-0'>
          <Button type='button' variant='outline' disabled={pending} onClick={close}>取消</Button>
          <Button type='submit' form={fields + '-form'} variant={statusChange && user?.enabled ? 'destructive' : 'default'} disabled={pending}>
            {pending ? '正在保存…' : statusChange ? statusAction : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

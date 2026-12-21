import { TablePagination, TABLE_PAGE_SIZE } from '@/components/table-pagination'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { UserDisplay } from '@/components/user-display'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { KeyRound, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Field, FieldLabel } from '@/components/ui/field'
import { RequiredMark } from '@/components/required-mark'
import { governanceRequest as request, roleLabel, roleOptionsKey as roleKey, rolesKey, usersKey } from '@/features/identity/governance'
import { type IdentitySession, hasPermission, identitySessionKey } from '@/features/identity/session'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Switch } from '@/components/ui/switch'
import { PasswordDialog } from '@/features/identity/password-dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DepartmentManagement, DepartmentTreeSelect, type DepartmentOption } from '@/features/identity/departments'

const path = '/api/v1/governance/users'
const columns = ['用户', '邮箱或用户名', '部门', '角色', '启用', '操作']

type DirectoryUser = {
  id: string
  username: string
  display_name: string
  role: string
  department_id: string
  department_name: string
  enabled: boolean
  can_edit: boolean
  can_delete: boolean
}

type DirectoryPage = { items: DirectoryUser[]; next_cursor: string | null }

type Editor = { kind: 'create' } | { kind: 'edit'; user: DirectoryUser }

export function UserDirectoryPage({ session, sessionClient }: {
  session: IdentitySession
  sessionClient: QueryClient
}) {
  const queryClient = useQueryClient()
  const [role, setRole] = useState('all')
  const [enabled, setEnabled] = useState('all')
  const [pageSize, setPageSize] = useState<number>(TABLE_PAGE_SIZE)
  const [cursors, setCursors] = useState([''])
  const cursor = cursors[cursors.length - 1]
  const [removing, setRemoving] = useState<DirectoryUser>()
  const createButton = useRef<HTMLButtonElement>(null)
  const rowTrigger = useRef<HTMLButtonElement>(null)
  const [resetting, setResetting] = useState<DirectoryUser>()
  const mayUpdate = hasPermission(session, 'identity.update_user_status')
  const [editor, setEditor] = useState<Editor>()
  const directory = useQuery({
    queryKey: [...usersKey, cursor, role, enabled, pageSize],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ limit: String(pageSize) })
      if (cursor) params.set('after', cursor)
      if (role !== 'all') params.set('role', role.slice('role:'.length))
      if (enabled !== 'all') params.set('enabled', String(enabled === 'enabled'))
      return request<DirectoryPage>(sessionClient, path + '?' + params, { signal })
    },
  })
  const departments = useQuery({
    queryKey: ['identity-departments'],
    queryFn: ({ signal }) => request<{ items: DepartmentOption[] }>(sessionClient, '/api/v1/governance/departments', { signal }),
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
  const failure = directory.error ?? roles.error ?? filterRoles.error ?? departments.error
  const ready = !directory.isPending && !roles.isPending && !departments.isPending && !failure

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

  const statusChange = useMutation({
    mutationFn: ({ user, enabled }: { user: DirectoryUser; enabled: boolean }) => save({ enabled }, user),
    onError: (failure) => toast.error('更新状态失败', { description: failure.message }),
  })

  async function resetPassword(user: DirectoryUser, newPassword: string) {
    await request<void>(sessionClient, path + '/' + user.id + '/password', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ new_password: newPassword }),
    })
    toast.success('密码已重置')
    if (user.id === session.user_id)
      void sessionClient.invalidateQueries({ queryKey: identitySessionKey })
  }

  function restoreRowFocus() {
    if (rowTrigger.current?.isConnected) rowTrigger.current.focus()
    else createButton.current?.focus()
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
    <Tabs defaultValue='users' className='flex min-w-0 flex-col gap-4'>
      <TabsList><TabsTrigger value='users'>用户</TabsTrigger><TabsTrigger value='departments'>部门</TabsTrigger></TabsList>
      <TabsContent value='users' className='mt-0'>
    <section className='flex min-w-0 flex-col gap-4' aria-labelledby='user-directory-title'>
      <div className='flex flex-wrap items-center justify-between gap-3 border-b pb-3'>
        <div>
          <h2 id='user-directory-title' className='text-sm font-semibold'>用户管理</h2>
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
      {(directory.isPending || roles.isPending) && <p role='status' className='text-sm text-muted-foreground'>正在加载用户管理…</p>}
      {ready && users.length > 0 && (
        <Table aria-label='用户管理'>
          <TableHeader><TableRow>
            {columns.map((column) => <TableHead key={column} className={column === '操作' ? 'text-right' : undefined}>{column}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>
            {users.map((user) => (
              <TableRow key={user.id}>
                <TableCell className='min-w-28 font-medium'>
                  <div className='flex items-center gap-2'>
                    <UserDisplay user={{ username: user.username, display_name: user.display_name,
                      role: user.role, department_name: user.department_name }} />
                  </div>
                </TableCell>
                <TableCell className='min-w-32 break-all'>{user.username}</TableCell>
                <TableCell className='max-w-48 break-all'>{user.department_name}</TableCell>
                <TableCell className='max-w-40 break-all'>{roleLabel(user.role)}</TableCell>
                <TableCell>
                  <Switch checked={user.enabled} aria-label={'启用账号 ' + user.username}
                    disabled={!mayUpdate || !user.can_edit || user.id === session.user_id || statusChange.isPending}
                    onCheckedChange={(enabled) => statusChange.mutate({ user, enabled })} />
                </TableCell>
                <TableCell>
                  <div className='flex justify-end gap-1'>
                    <Button type='button' variant='outline' size='icon-sm' title='编辑'
                      aria-label={'编辑用户 ' + user.username} disabled={!mayUpdate || !user.can_edit}
                      onClick={() => setEditor({ kind: 'edit', user })}><Pencil aria-hidden='true' /></Button>
                    <Button type='button' variant='outline' size='icon-sm' title='重置密码'
                      aria-label={'重置密码 ' + user.username} disabled={!mayUpdate || !user.can_edit}
                      onClick={(event) => { rowTrigger.current = event.currentTarget; setResetting(user) }}>
                      <KeyRound aria-hidden='true' />
                    </Button>
                    <Button type='button' variant='destructive' size='icon-sm' title='删除'
                      aria-label={'删除用户 ' + user.username} disabled={!mayUpdate || !user.can_delete}
                      onClick={(event) => { rowTrigger.current = event.currentTarget; setRemoving(user) }}>
                      <Trash2 aria-hidden='true' />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {ready && users.length === 0 && (
        <p className='text-sm text-muted-foreground'>暂无结果</p>
      )}
      <TablePagination page={cursors.length - 1} pageSize={pageSize}
        onPageSizeChange={(size) => { setPageSize(size); setCursors(['']) }} hasNext={!!directory.data?.next_cursor} pending={directory.isFetching}
        onPageChange={page => page < cursors.length - 1 ? changePage() : changePage(directory.data?.next_cursor ?? undefined)} />
      {removing && <DeleteConfirmation title='删除用户' name={removing.display_name + '（' + removing.username + '）'}
        consequence='此账号的会话将立即失效，已有业务资料会保留。'
        close={() => setRemoving(undefined)} remove={() => remove(removing)} restoreFocus={restoreRowFocus} />}
      {resetting && mayUpdate && <PasswordDialog mode='reset' username={resetting.username}
        close={() => setResetting(undefined)} restoreFocus={restoreRowFocus}
        save={(password) => resetPassword(resetting, password)} />}
      {editor && (editor.kind === 'create' || mayUpdate) && <UserDialog editor={editor} roles={assignableRoles}
        departments={departments.data?.items ?? []} ownId={session.user_id}
        close={() => setEditor(undefined)} save={save} />}
    </section>
    </TabsContent>
    <TabsContent value='departments' className='mt-0'><DepartmentManagement sessionClient={sessionClient} canEdit={mayUpdate} /></TabsContent>
    </Tabs>
  )
}

function UserDialog({ editor, roles, departments, ownId, close, save }: {
  editor: Editor
  roles: string[]
  departments: DepartmentOption[]
  ownId: string
  close: () => void
  save: (payload: object, user?: DirectoryUser) => Promise<void>
}) {
  const [trigger] = useState(() => document.activeElement)
  const fields = useId()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const user = editor.kind === 'create' ? undefined : editor.user
  const defaultDepartment = departments.find(department => department.full_name === '总部')?.id ?? departments[0]?.id ?? ''
  const [departmentId, setDepartmentId] = useState(user?.department_id ?? defaultDepartment)
  useEffect(() => { if (!departmentId && defaultDepartment) setDepartmentId(defaultDepartment) }, [departmentId, defaultDepartment])
  const title = user ? '编辑用户' : '新建用户'
  const ownAccount = user?.id === ownId

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const username = String(data.get('username') ?? '').trim()
    const displayName = String(data.get('display_name') ?? '').trim()
    const role = data.get('role')
    if (!departmentId) {
      setError('请选择部门')
      return
    }
    const payload = {
      ...(!user || user.username !== username ? { username } : {}),
      ...(!user || user.display_name !== displayName ? { display_name: displayName } : {}),
      ...(!ownAccount && (!user || user.role !== role) ? { role } : {}),
      ...(!user || user.department_id !== departmentId ? { department_id: departmentId } : {}),
    }
    setPending(true)
    setError('')
    try {
      await save(payload, user)
    } catch (failure) {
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
            {user ? '更新登录标识、显示名及角色。' : '新账号使用系统配置的默认密码。'}
          </DialogDescription>
        </DialogHeader>
        <form id={fields + '-form'} className='flex min-h-0 flex-1 flex-col gap-4' onSubmit={submit} aria-busy={pending}>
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
            <Field className='gap-2'>
              <FieldLabel htmlFor={fields + '-department'} className='gap-0'>部门<RequiredMark /></FieldLabel>
              <DepartmentTreeSelect id={fields + '-department'} items={departments} value={departmentId} onValueChange={setDepartmentId} disabled={pending} />
            </Field>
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
          {error && <p className='text-sm text-destructive' role='alert'>{error}</p>}
        </form>
        <DialogFooter className='shrink-0'>
          <Button type='button' variant='outline' disabled={pending} onClick={close}>取消</Button>
          <Button type='submit' form={fields + '-form'} disabled={pending}>
            {pending ? '正在保存…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

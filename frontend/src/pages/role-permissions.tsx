import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Eye, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useId, useRef, useState, type FormEvent } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { RequiredMark } from '@/components/required-mark'
import { GovernanceError, governanceRequest, roleLabel, roleOptionsKey, rolesKey, usersKey } from '@/features/identity/governance'
import { identitySessionKey, type IdentitySession } from '@/features/identity/session'
import { ScrollArea } from '@/components/ui/scroll-area'

const path = '/api/v1/governance/roles'
const permissionsKey = ['governance', 'permissions'] as const

type Role = { slug: string; permissions: string[]; built_in: boolean; can_edit: boolean; can_delete: boolean; version: string }
type Permission = { id: string; group: string; label: string; can_grant: boolean }
type Editor = { role?: Role }

function permissionGroups(catalog: Permission[]) {
  const groups = new Map<string, Permission[]>()
  for (const item of catalog) {
    const permissions = groups.get(item.group) ?? []
    permissions.push(item)
    groups.set(item.group, permissions)
  }
  return [...groups]
}

export function RolePermissionsPage({ session, sessionClient }: {
  session: IdentitySession
  sessionClient: QueryClient
}) {
  const queryClient = useQueryClient()
  const [kind, setKind] = useState('all')
  const [viewing, setViewing] = useState<Role>()
  const [removing, setRemoving] = useState<Role>()
  const [editor, setEditor] = useState<Editor>()
  const trigger = useRef<HTMLButtonElement>(null)
  const createButton = useRef<HTMLButtonElement>(null)
  const paging = useServerTablePage(kind)
  const params = new URLSearchParams({ offset: String(paging.offset), limit: String(paging.pageSize) })
  if (kind !== 'all') params.set('kind', kind)
  const roles = useQuery({
    queryKey: [...rolesKey, params.toString()],
    queryFn: ({ signal }) => governanceRequest<{ items: Role[]; total: number }>(sessionClient, path + '?' + params, { signal }),
    refetchOnWindowFocus: true,
  })
  const directory = useQuery({
    queryKey: permissionsKey,
    queryFn: ({ signal }) => governanceRequest<{ items: Permission[] }>(sessionClient, path + '/permissions', { signal }),
  })
  const items = roles.data?.items ?? []
  const catalog = directory.data?.items ?? []
  const failure = roles.error ?? directory.error
  const loading = roles.isPending || directory.isPending

  async function refresh() {
    await Promise.all([roles.refetch(), directory.refetch()])
  }

  async function save(permissions: string[], slug: string, existing?: Role) {
    const updated = await governanceRequest<Role>(sessionClient, existing ? path + '/' + encodeURIComponent(existing.slug) : path, {
      method: existing ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(existing ? { 'If-Match': existing.version } : {}) },
      body: JSON.stringify(existing ? { permissions } : { slug, permissions }),
    })
    setEditor(undefined)
    toast.success(existing ? '已保存角色权限' : '已新建角色')
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: rolesKey }),
      queryClient.invalidateQueries({ queryKey: roleOptionsKey }),
      queryClient.invalidateQueries({ queryKey: usersKey }),
    ])
    if (updated.slug === session.role)
      void sessionClient.invalidateQueries({ queryKey: identitySessionKey })
  }

  async function remove(role: Role) {
    await governanceRequest<void>(sessionClient, path + '/' + encodeURIComponent(role.slug), {
      method: 'DELETE', headers: { 'If-Match': role.version },
    })
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: rolesKey }),
      queryClient.invalidateQueries({ queryKey: roleOptionsKey }),
    ])
    toast.success('已删除角色')
  }

  function restoreFocus() {
    const previous = trigger.current
    if (previous?.isConnected) previous.focus()
    else createButton.current?.focus()
  }

  function openEditor(button: HTMLButtonElement | null, role?: Role) {
    trigger.current = button
    setEditor({ role })
  }

  return (
    <section className='flex min-w-0 flex-col gap-4' aria-labelledby='role-directory-title'>
      <div className='flex flex-wrap items-center justify-between gap-3 border-b pb-3'>
        <div>
          <h2 id='role-directory-title' className='text-sm font-semibold'>角色目录</h2>
          <p className='mt-1 text-xs text-muted-foreground'>当前租户 {session.tenant_id}</p>
        </div>
        <div className='flex items-center gap-2'>
          <Button ref={createButton} size='sm' disabled={loading || !!failure}
            onClick={() => openEditor(createButton.current)}>
            <Plus aria-hidden='true' /> 新建角色
          </Button>
        </div>
      </div>
      {failure && <Alert variant='destructive' role='alert'><AlertDescription>{failure.message}</AlertDescription></Alert>}
      {loading && <p role='status' className='text-sm text-muted-foreground'>正在加载角色与权限…</p>}
      <div className='flex flex-wrap items-center gap-2'>
        <TableFilter label='角色类型' allLabel='全部类型' options={{ builtin: '内置', custom: '自定义' }} value={kind} onChange={setKind} />
        <TableRefresh busy={roles.isFetching || directory.isFetching} refresh={() => void refresh()} />
      </div>
      {!loading && !failure && !items.length && <p className='text-sm text-muted-foreground'>暂无结果</p>}
      {!loading && !failure && items.length > 0 && (
        <Table aria-label='角色目录'>
          <TableHeader><TableRow>
            <TableHead>角色</TableHead><TableHead>类型</TableHead><TableHead>权限</TableHead><TableHead className='text-right'>操作</TableHead>
          </TableRow></TableHeader>
          <TableBody>{items.map((role) => (
            <TableRow key={role.slug}>
              <TableCell className='min-w-28 break-all font-medium'>{roleLabel(role.slug)}</TableCell>
              <TableCell className='whitespace-nowrap'><Badge variant='outline'>{role.built_in ? '内置' : '自定义'}</Badge></TableCell>
              <TableCell className='whitespace-nowrap'>{role.permissions.includes('*') ? '全部权限' : role.permissions.length + ' 项权限'}</TableCell>
              <TableCell>
                <div className='flex justify-end gap-1'>
                  <Button type='button' variant='outline' size='icon-sm' title='查看权限' aria-label={'查看权限 ' + roleLabel(role.slug)}
                    onClick={(event) => { trigger.current = event.currentTarget; setViewing(role) }}><Eye aria-hidden='true' /></Button>
                  <Button type='button' variant='outline' size='icon-sm' title='编辑权限' aria-label={'编辑权限 ' + roleLabel(role.slug)}
                    disabled={!role.can_edit} onClick={(event) => openEditor(event.currentTarget, role)}><Pencil aria-hidden='true' /></Button>
                  <Button type='button' variant='destructive' size='icon-sm' title='删除角色' aria-label={'删除角色 ' + roleLabel(role.slug)}
                    disabled={!role.can_delete} onClick={(event) => { trigger.current = event.currentTarget; setRemoving(role) }}>
                    <Trash2 aria-hidden='true' />
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      )}
      {viewing && (
        <Dialog open onOpenChange={(open) => { if (!open) setViewing(undefined) }}>
          <DialogContent className='flex max-h-[88vh] flex-col' onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus() }}>
            <DialogHeader>
              <DialogTitle>{roleLabel(viewing.slug)}的权限</DialogTitle>
              <DialogDescription>角色标识 {viewing.slug}</DialogDescription>
            </DialogHeader>
            <ScrollArea className='pr-3' viewportClassName='!h-auto max-h-[calc(88dvh-10rem)]'><PermissionSummary role={viewing} catalog={catalog} /></ScrollArea>
          </DialogContent>
        </Dialog>
      )}
      <TablePagination {...paging} pageCount={tablePageCount(roles.data?.total, paging.pageSize)} pending={roles.isFetching} />
      {removing && <DeleteConfirmation title='删除角色' name={roleLabel(removing.slug)}
        consequence='删除后，用户管理将不再提供此角色。'
        close={() => setRemoving(undefined)} remove={() => remove(removing)} restoreFocus={restoreFocus} />}
      {editor && <RoleDialog role={editor.role} catalog={catalog} save={save} refresh={refresh}
        close={() => setEditor(undefined)} restoreFocus={restoreFocus} />}
    </section>
  )
}

function PermissionSummary({ role, catalog }: { role: Role; catalog: Permission[] }) {
  if (!role.permissions.length) return <p className='text-sm text-muted-foreground'>尚未授予原子权限</p>
  const known = catalog.filter((item) => role.permissions.includes(item.id))
  const unknown = role.permissions.filter((permission) => permission !== '*' && !catalog.some((item) => item.id === permission))
  return (
    <div className='space-y-4'>
      {role.permissions.includes('*') &&
        <p className='text-sm'>通配权限 <code>*</code> 授予所有现有及未来权限</p>}
      {permissionGroups(known).map(([group, items]) => (
        <div key={group}>
          <h4 className='mb-2 text-xs font-medium text-muted-foreground'>{group}</h4>
          <ul className='flex flex-wrap gap-2'>
            {items.map((item) => <li key={item.id}><Badge variant='outline'>{item.label}</Badge></li>)}
          </ul>
        </div>
      ))}
      {!!unknown.length && (
        <div>
          <h4 className='mb-2 text-xs font-medium text-muted-foreground'>历史权限</h4>
          <ul className='flex flex-wrap gap-2'>
            {unknown.map((item) => <li key={item}><Badge variant='outline'>{item}</Badge></li>)}
          </ul>
        </div>
      )}
    </div>
  )
}

function RoleDialog({ role, catalog, save, refresh, close, restoreFocus }: {
  role?: Role
  catalog: Permission[]
  save: (permissions: string[], slug: string, role?: Role) => Promise<void>
  refresh: () => Promise<void>
  close: () => void
  restoreFocus: () => void
}) {
  const id = useId()
  const original = role?.permissions ?? []
  const wildcard = original.includes('*')
  const [keepWildcard, setKeepWildcard] = useState(wildcard)
  const [selected, setSelected] = useState(() => new Set([
    ...original.filter((item) => item !== '*'),
    ...(wildcard ? catalog.map((item) => item.id) : []),
  ]))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const unknown = original.filter((permission) => permission !== '*' && !catalog.some((item) => item.id === permission))

  function toggle(permission: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) next.add(permission)
      else next.delete(permission)
      return next
    })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const slug = String(new FormData(event.currentTarget).get('slug') ?? '')
    setPending(true)
    setError('')
    try {
      await save(keepWildcard ? original : [...selected], slug, role)
    } catch (failure) {
      setStale(failure instanceof GovernanceError && failure.status === 412)
      setError(failure instanceof Error ? failure.message : '保存失败，请重试')
    } finally {
      setPending(false)
    }
  }

  async function reload() {
    setPending(true)
    await refresh()
    close()
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) close() }}>
      <DialogContent showCloseButton={false} className='flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-xl'
        onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus() }}>
        <DialogHeader>
          <DialogTitle>{role ? '编辑权限 · ' + roleLabel(role.slug) : '新建角色'}</DialogTitle>
          <DialogDescription>
            {role ? '权限在该角色用户的下一次请求中生效。' : '保存后可在用户管理分配此角色。'}
          </DialogDescription>
        </DialogHeader>
        <form id={id + '-form'} onSubmit={submit} className='flex min-h-0 flex-1 flex-col gap-4' aria-busy={pending}>
          <ScrollArea className='pr-3' viewportClassName='!h-auto max-h-[calc(100dvh-14rem)] p-1.5'><fieldset disabled={pending || stale} className='space-y-4'>
            {!role && (
              <Field className='gap-2'>
                <FieldLabel htmlFor={id + '-slug'} className='gap-0'>角色标识<RequiredMark /></FieldLabel>
                <Input id={id + '-slug'} name='slug' autoComplete='off' autoCapitalize='none' spellCheck={false}
                  pattern='[a-z0-9][a-z0-9_\-]*' maxLength={64} required aria-describedby={id + '-slug-hint'} />
                <FieldDescription id={id + '-slug-hint'}>
                  以小写字母或数字开头，可用下划线和连字符，最长 64 个字符。
                </FieldDescription>
              </Field>
            )}
            {wildcard && (
              <div className='space-y-2 rounded-md border p-3'>
                <PermissionToggle permission='*' label='保留通配权限' checked={keepWildcard}
                  onChange={setKeepWildcard} description={id + '-wildcard-hint'} />
                <p id={id + '-wildcard-hint'} className='text-xs text-muted-foreground'>
                  取消勾选可改为下列原子权限，今后新增的权限需单独授予。
                </p>
              </div>
            )}
            <div className='grid gap-3 sm:grid-cols-2'>
              {permissionGroups(catalog).map(([group, items]) => (
                <fieldset key={group} disabled={keepWildcard} className='min-w-0 space-y-2 rounded-md border px-3 pb-3 pt-2'>
                  <legend className='px-1 text-xs font-medium'>{group}</legend>
                  {items.map((item) => (
                    <PermissionToggle key={item.id} permission={item.id} label={item.label}
                      checked={keepWildcard || selected.has(item.id)} disabled={!item.can_grant}
                      onChange={(checked) => toggle(item.id, checked)} />
                  ))}
                </fieldset>
              ))}
            </div>
            {!!unknown.length && (
              <fieldset disabled={keepWildcard} className='space-y-2 rounded-md border px-3 pb-3 pt-2'>
                <legend className='px-1 text-xs font-medium'>历史权限</legend>
                <p className='text-xs text-muted-foreground'>现有记录可以保留或移除。</p>
                {unknown.map((item) => (
                  <PermissionToggle key={item} permission={item} checked={selected.has(item)}
                    onChange={(checked) => toggle(item, checked)} />
                ))}
              </fieldset>
            )}
          </fieldset></ScrollArea>
          {error && <p role='alert' className='text-sm text-destructive'>{error}</p>}
        </form>
        <DialogFooter className='shrink-0'>
          <Button type='button' variant='outline' onClick={close} disabled={pending}>取消</Button>
          {stale
            ? <Button type='button' onClick={() => void reload()} disabled={pending}>重新加载角色</Button>
            : <Button type='submit' form={id + '-form'} disabled={pending}>{pending ? '正在保存…' : '保存'}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PermissionToggle({ permission, label, checked, disabled, onChange, description }: {
  permission: string
  label?: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
  description?: string
}) {
  const id = useId()
  return (
    <Field orientation='horizontal' className='items-start gap-2'>
      <Checkbox id={id} checked={checked} disabled={disabled} aria-describedby={description}
        className='mt-0.5' onCheckedChange={(value) => onChange(value === true)} />
      <FieldLabel htmlFor={id} className='block min-w-0 break-all font-normal leading-tight'>
        {label && <span className='block'>{label}</span>}
        <code className='block text-xs text-muted-foreground'>{permission}</code>
      </FieldLabel>
    </Field>
  )
}

import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { TableEmptyRow } from '@/components/table-empty-row'
import { TableLoadingRow } from '@/components/table-loading-row'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { RequiredMark } from '@/components/required-mark'
import { UserDisplay } from '@/components/user-display'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Badge } from '@/components/ui/badge'
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from '@/components/ui/combobox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { governanceRequest as request } from '@/features/identity/governance'

const endpoint = '/api/v1/governance/departments'
export type DepartmentOption = {
  id: string
  name: string
  code: string | null
  manager_user_id: string | null
  manager_name: string | null
  manager_username: string | null
  parent_id: string | null
  parent_name: string | null
  full_name: string
  depth: number
}
type DepartmentResponse = { items: DepartmentOption[] }
type ManagerOption = { id: string; display_name: string; username: string }

export function DepartmentTreeSelect({ id, items, value, onValueChange, disabled = false, rootLabel = '无上级部门', rootValue = 'none', excludeIds = [], size = 'default', showRoot = true }: {
  id?: string
  items: DepartmentOption[]
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  rootLabel?: string
  rootValue?: string
  excludeIds?: string[]
  size?: 'sm' | 'default'
  showRoot?: boolean
}) {
  const [open, setOpen] = useState(false)
  const selected = items.find(item => item.id === value)
  const filtered = items.filter(item => !excludeIds.includes(item.id))
  const children = new Map<string | null, DepartmentOption[]>()
  for (const item of filtered) {
    const siblings = children.get(item.parent_id) ?? []
    siblings.push(item)
    children.set(item.parent_id, siblings)
  }
  function node(parentId: string | null, depth = 0): React.ReactNode {
    return (children.get(parentId) ?? []).map(item => {
      const nested = children.has(item.id)
      return <DepartmentTreeNode key={item.id} item={item} depth={depth} selected={value === item.id}
        nested={nested} onSelect={() => { onValueChange(item.id); setOpen(false) }}>
        {nested ? node(item.id, depth + 1) : null}
      </DepartmentTreeNode>
    })
  }
  return <Select value={value} onValueChange={onValueChange} open={open} onOpenChange={setOpen} disabled={disabled}>
    <SelectTrigger id={id} size={size} className='w-full'>
      <SelectValue placeholder={rootLabel}>{selected?.full_name ?? rootLabel}</SelectValue>
    </SelectTrigger>
    <SelectContent position='popper'>
      <div role='tree' aria-label='部门层级' className='flex flex-col gap-0.5'>
        {showRoot && <Button type='button' variant={value === rootValue ? 'secondary' : 'ghost'} size='sm'
          className='w-full justify-start font-normal' onClick={() => { onValueChange(rootValue); setOpen(false) }}>
          {rootLabel}
        </Button>}
        {node(null)}
      </div>
    </SelectContent>
  </Select>
}

function DepartmentTreeNode({ item, depth, selected, nested, onSelect, children }: {
  item: DepartmentOption
  depth: number
  selected: boolean
  nested: boolean
  onSelect: () => void
  children?: React.ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const row = <div role='treeitem' aria-selected={selected} aria-expanded={nested ? expanded : undefined}
    className='flex min-w-0 items-center gap-0.5' style={{ paddingInlineStart: depth * 16 }}>
    {nested ? <CollapsibleTrigger asChild>
      <Button type='button' variant='ghost' size='icon-xs' aria-label={(expanded ? '收起' : '展开') + item.name}>
        {expanded ? <ChevronDown /> : <ChevronRight />}
      </Button>
    </CollapsibleTrigger> : <span className='size-7 shrink-0' />}
    <Button type='button' variant={selected ? 'secondary' : 'ghost'} size='sm'
      className='min-w-0 flex-1 justify-start font-normal' onClick={onSelect}>
      <span className='truncate'>{item.name}</span>
    </Button>
  </div>
  if (!nested) return row
  return <Collapsible open={expanded} onOpenChange={setExpanded}>
    {row}
    <CollapsibleContent className='flex flex-col gap-0.5'>{children}</CollapsibleContent>
  </Collapsible>
}

export function DepartmentManagement({ sessionClient, canEdit }: { sessionClient: QueryClient; canEdit: boolean }) {
  const client = useQueryClient()
  const departments = useQuery({
    queryKey: ['identity-departments'],
    queryFn: ({ signal }) => request<DepartmentResponse>(sessionClient, endpoint, { signal }),
  })
  const [editing, setEditing] = useState<DepartmentOption | 'new' | null>(null)
  const [removing, setRemoving] = useState<DepartmentOption | null>(null)
  const items = departments.data?.items ?? []
  const refresh = () => client.invalidateQueries({ queryKey: ['identity-departments'] })
  const save = useMutation({
    mutationFn: async (payload: object) => request<DepartmentOption>(sessionClient,
      editing === 'new' ? endpoint : endpoint + '/' + editing?.id, {
        method: editing === 'new' ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      }),
    onSuccess: () => { setEditing(null); void refresh(); toast.success('部门已保存') },
    onError: error => toast.error('保存部门失败', { description: error.message }),
  })
  const remove = useMutation({
    mutationFn: (department: DepartmentOption) => request<void>(sessionClient, endpoint + '/' + department.id, { method: 'DELETE' }),
    onSuccess: () => { setRemoving(null); void refresh(); toast.success('部门已删除') },
    onError: error => toast.error('删除部门失败', { description: error.message }),
  })
  return <section className='flex min-w-0 flex-col gap-4'>
    {canEdit && <div className='flex items-center justify-end gap-2'>
      <Button size='sm' onClick={() => setEditing('new')}><Plus /> 新建部门</Button>
    </div>}
    {departments.error && <Alert variant='destructive'><AlertDescription>{departments.error.message}</AlertDescription></Alert>}
    {(!departments.isError || items.length > 0) && (
      <Table aria-label='部门管理'>
        <TableHeader><TableRow><TableHead>部门</TableHead><TableHead>部门编号</TableHead><TableHead>负责人</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader>
        <TableBody>
          {departments.isPending && <TableLoadingRow columns={4} label='正在加载部门' />}
          {departments.isSuccess && !items.length && <TableEmptyRow columns={4} />}
          {items.map(item => <TableRow key={item.id}>
          <TableCell className='font-medium'><span className='inline-block' style={{ paddingInlineStart: item.depth * 20 }}>{item.depth ? '└ ' : ''}{item.name}{item.parent_id === null && <Badge variant='outline' className='ms-2'>默认</Badge>}</span></TableCell>
          <TableCell>{item.code || '—'}</TableCell>
          <TableCell>{item.manager_name ? <UserDisplay user={{
            display_name: item.manager_name, username: item.manager_username ?? '',
            role: null,
          }} /> : '—'}</TableCell>
          <TableCell><div className='flex justify-end gap-1'>
            <Button type='button' variant='outline' size='icon-sm' title='编辑部门' aria-label={'编辑部门 ' + item.name}
              disabled={!canEdit} onClick={() => setEditing(item)}><Pencil /></Button>
            <Button type='button' variant='destructive' size='icon-sm' title='删除部门' aria-label={'删除部门 ' + item.name}
              disabled={!canEdit || (item.parent_id === null)} onClick={() => setRemoving(item)}><Trash2 /></Button>
          </div></TableCell>
        </TableRow>)}</TableBody>
      </Table>
    )}
    {editing && <DepartmentDialog item={editing === 'new' ? undefined : editing} items={items}
      sessionClient={sessionClient} pending={save.isPending} close={() => setEditing(null)}
      save={payload => save.mutate(payload)} />}
    {removing && <DeleteConfirmation title='删除部门' name={removing.full_name}
      consequence='部门下存在成员或下级部门时，需要先调整其归属。'
      close={() => setRemoving(null)} remove={() => remove.mutateAsync(removing)} />}
  </section>
}

function DepartmentDialog({ item, items, sessionClient, pending, close, save }: {
  item?: DepartmentOption
  items: DepartmentOption[]
  sessionClient: QueryClient
  pending: boolean
  close: () => void
  save: (payload: object) => void
}) {
  const [name, setName] = useState(item?.name ?? '')
  const [code, setCode] = useState(item?.code ?? '')
  const defaultParentId = items.find(dept => dept.parent_id === null)?.id ?? ''
  const [parentId, setParentId] = useState(item ? (item.parent_id ?? 'none') : defaultParentId)
  const [managerId, setManagerId] = useState(item?.manager_user_id ?? '')
  const allowedParentIds = new Set<string>()
  if (item) {
    const descendants = new Set([item.id])
    let changed = true
    while (changed) {
      changed = false
      for (const dept of items) if (dept.parent_id && descendants.has(dept.parent_id) && !descendants.has(dept.id)) {
        descendants.add(dept.id); changed = true
      }
    }
    descendants.forEach(id => allowedParentIds.add(id))
  }
  const parents = items.filter(dept => !allowedParentIds.has(dept.id))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    save({ name: name.trim(), code: code.trim() || null,
      parent_id: parentId === 'none' ? null : parentId,
      manager_user_id: managerId })
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) close() }}>
    <DialogContent className='flex max-h-[calc(100dvh-2rem)] flex-col'>
      <DialogHeader><DialogTitle>{item ? '编辑部门' : '新建部门'}</DialogTitle>
        <DialogDescription>部门负责人将成为该部门群的群主。</DialogDescription></DialogHeader>
      <form id='department-form' className='flex min-h-0 flex-col gap-4' onSubmit={submit}>
        <Field className='gap-2'><FieldLabel htmlFor='department-name' className='gap-0'>部门名称<RequiredMark /></FieldLabel>
          <Input id='department-name' value={name} onChange={event => setName(event.target.value)} maxLength={128} required /></Field>
        <Field className='gap-2'><FieldLabel htmlFor='department-code' className='gap-0'>部门编号<RequiredMark /></FieldLabel>
          <Input id='department-code' value={code} required onChange={event => setCode(event.target.value)} maxLength={64} /></Field>
        <Field className='gap-2'><FieldLabel htmlFor='department-parent'>上级部门</FieldLabel>
          <DepartmentTreeSelect id='department-parent' items={parents} value={parentId}
            onValueChange={setParentId} rootLabel='请选择上级部门' showRoot={false}
            disabled={pending || (!!item && item.parent_id === null)} /></Field>
        <Field className='gap-2'><FieldLabel htmlFor='department-manager' className='gap-0'>部门负责人<RequiredMark /></FieldLabel>
          <DepartmentManagerSelect sessionClient={sessionClient} value={managerId} onValueChange={setManagerId}
            initial={item?.manager_user_id ? { id: item.manager_user_id, display_name: item.manager_name ?? '', username: item.manager_username ?? '' } : null}
            disabled={pending} /></Field>
      </form>
      <DialogFooter><Button type='button' variant='outline' disabled={pending} onClick={close}>取消</Button>
        <Button type='submit' form='department-form' disabled={pending || !name.trim() || !code.trim() || !parentId || !managerId}>{pending ? '正在保存…' : '保存'}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}

function managerLabel(manager: ManagerOption) {
  return manager.display_name + ' · ' + manager.username
}

function DepartmentManagerSelect({ sessionClient, value, onValueChange, initial, disabled }: {
  sessionClient: QueryClient
  value: string
  onValueChange: (id: string) => void
  initial: ManagerOption | null
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState(initial ? managerLabel(initial) : '')
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [selected, setSelected] = useState(initial)
  const query = search.trim()

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(query), 200)
    return () => window.clearTimeout(timer)
  }, [query])

  const managers = useQuery({
    queryKey: ['identity-department-managers', term],
    queryFn: ({ signal }) => request<{ items: ManagerOption[] }>(sessionClient,
      endpoint + '/manager-options?' + new URLSearchParams({ query: term }), { signal }),
    enabled: open && !!term && term === query,
    staleTime: 15_000,
  })
  const matches = query && term === query ? managers.data?.items ?? [] : []
  const current = selected?.id === value ? selected : null
  const results = current ? [current, ...matches.filter(manager => manager.id !== current.id)] : matches

  return <Combobox items={results} filter={null} value={current}
    itemToStringLabel={managerLabel} itemToStringValue={manager => manager.id}
    isItemEqualToValue={(left, right) => left.id === right.id}
    inputValue={input} onInputValueChange={(next, { reason }) => {
      setInput(next)
      if (reason === 'input-change') setSearch(next)
    }} onValueChange={(next, details) => {
      if (!next) { details.cancel(); return }
      setSelected(next)
      onValueChange(next.id)
    }} open={open} onOpenChange={next => {
      setOpen(next)
      if (!next) { setSearch(''); setTerm('') }
    }} disabled={disabled} required>
    <ComboboxInput id='department-manager' placeholder='请选择负责人' className='w-full' maxLength={128} />
    <ComboboxContent>
      <ComboboxEmpty>{query && (term !== query || managers.isFetching) ? '正在搜索…' : query && managers.isError ? '搜索失败' : '暂无结果'}</ComboboxEmpty>
      <ComboboxList>
        {(manager: ManagerOption) => <ComboboxItem key={manager.id} value={manager} highlight='neutral'>
          {managerLabel(manager)}
        </ComboboxItem>}
      </ComboboxList>
    </ComboboxContent>
  </Combobox>
}

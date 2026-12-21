import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Building2, ChevronDown, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { DeleteConfirmation } from '@/components/delete-confirmation'
import { RequiredMark } from '@/components/required-mark'
import { UserDisplay } from '@/components/user-display'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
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

export function DepartmentTreeSelect({ id, items, value, onValueChange, disabled = false, rootLabel = '无上级部门', rootValue = 'none', excludeIds = [] }: {
  id?: string
  items: DepartmentOption[]
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  rootLabel?: string
  rootValue?: string
  excludeIds?: string[]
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
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button id={id} type='button' variant='outline' disabled={disabled}
        className='h-9 w-full justify-between font-normal'>
        <span className='flex min-w-0 items-center gap-2 truncate'>
          <Building2 className='size-4 shrink-0 text-muted-foreground' />
          <span className='truncate'>{selected?.full_name ?? rootLabel}</span>
        </span>
        <ChevronDown className='size-4 shrink-0 opacity-50' />
      </Button>
    </PopoverTrigger>
    <PopoverContent align='start' className='w-[var(--radix-popover-trigger-width)] min-w-64 p-1'>
      <ScrollArea viewportClassName='!h-auto max-h-72 p-1'>
        <div role='tree' aria-label='部门层级' className='space-y-0.5'>
          <Button type='button' variant={value === rootValue ? 'secondary' : 'ghost'} size='sm'
            className='w-full justify-start font-normal' onClick={() => { onValueChange(rootValue); setOpen(false) }}>
            <Building2 className='size-4 text-muted-foreground' />{rootLabel}
          </Button>
          {node(null)}
        </div>
      </ScrollArea>
    </PopoverContent>
  </Popover>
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
      <Building2 className='size-4 shrink-0 text-muted-foreground' />
      <span className='truncate'>{item.name}</span>
    </Button>
  </div>
  if (!nested) return row
  return <Collapsible open={expanded} onOpenChange={setExpanded}>
    {row}
    <CollapsibleContent>{children}</CollapsibleContent>
  </Collapsible>
}

export function DepartmentManagement({ sessionClient, canEdit }: { sessionClient: QueryClient; canEdit: boolean }) {
  const client = useQueryClient()
  const departments = useQuery({
    queryKey: ['identity-departments'],
    queryFn: ({ signal }) => request<DepartmentResponse>(sessionClient, endpoint, { signal }),
  })
  const managers = useQuery({
    queryKey: ['identity-department-managers'],
    queryFn: ({ signal }) => request<{ items: ManagerOption[] }>(sessionClient, endpoint + '/manager-options', { signal }),
    enabled: canEdit,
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
    <div className='flex items-center justify-between gap-3'>
      <p className='text-sm text-muted-foreground'>按层级管理部门，用户和负责人均从当前租户中选择。</p>
      {canEdit && <Button size='sm' onClick={() => setEditing('new')}><Plus /> 新建部门</Button>}
    </div>
    {departments.error && <Alert variant='destructive'><AlertDescription>{departments.error.message}</AlertDescription></Alert>}
    {departments.isPending ? <p role='status' className='text-sm text-muted-foreground'>正在加载部门…</p> :
      items.length ? <Table aria-label='部门管理'>
        <TableHeader><TableRow><TableHead>部门</TableHead><TableHead>部门编号</TableHead><TableHead>负责人</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader>
        <TableBody>{items.map(item => <TableRow key={item.id}>
          <TableCell className='font-medium'><span className='inline-block' style={{ paddingInlineStart: item.depth * 20 }}>{item.depth ? '└ ' : ''}{item.name}{item.parent_id === null && item.name === '总部' && <Badge variant='outline' className='ms-2'>默认</Badge>}</span></TableCell>
          <TableCell>{item.code || '—'}</TableCell>
          <TableCell>{item.manager_name ? <UserDisplay user={{
            display_name: item.manager_name, username: item.manager_username ?? '',
            role: null,
          }} /> : '—'}</TableCell>
          <TableCell><div className='flex justify-end gap-1'>
            <Button type='button' variant='outline' size='icon-sm' title='编辑部门' aria-label={'编辑部门 ' + item.name}
              disabled={!canEdit} onClick={() => setEditing(item)}><Pencil /></Button>
            <Button type='button' variant='destructive' size='icon-sm' title='删除部门' aria-label={'删除部门 ' + item.name}
              disabled={!canEdit || (item.depth === 0 && item.name === '总部')} onClick={() => setRemoving(item)}><Trash2 /></Button>
          </div></TableCell>
        </TableRow>)}</TableBody>
      </Table> : <p className='text-sm text-muted-foreground'>暂无结果</p>}
    {editing && <DepartmentDialog item={editing === 'new' ? undefined : editing} items={items}
      managers={managers.data?.items ?? []} pending={save.isPending} close={() => setEditing(null)}
      save={payload => save.mutate(payload)} />}
    {removing && <DeleteConfirmation title='删除部门' name={removing.full_name}
      consequence='部门下存在成员或下级部门时，需要先调整其归属。'
      close={() => setRemoving(null)} remove={() => remove.mutateAsync(removing)} />}
  </section>
}

function DepartmentDialog({ item, items, managers, pending, close, save }: {
  item?: DepartmentOption
  items: DepartmentOption[]
  managers: ManagerOption[]
  pending: boolean
  close: () => void
  save: (payload: object) => void
}) {
  const [name, setName] = useState(item?.name ?? '')
  const [code, setCode] = useState(item?.code ?? '')
  const [parentId, setParentId] = useState(item?.parent_id ?? 'none')
  const [managerId, setManagerId] = useState(item?.manager_user_id ?? 'none')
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
      manager_user_id: managerId === 'none' ? null : managerId })
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) close() }}>
    <DialogContent className='flex max-h-[calc(100dvh-2rem)] flex-col'>
      <DialogHeader><DialogTitle>{item ? '编辑部门' : '新建部门'}</DialogTitle>
        <DialogDescription>部门负责人和上级部门均可留空。</DialogDescription></DialogHeader>
      <form id='department-form' className='flex min-h-0 flex-col gap-4' onSubmit={submit}>
        <Field className='gap-2'><FieldLabel htmlFor='department-name' className='gap-0'>部门名称<RequiredMark /></FieldLabel>
          <Input id='department-name' value={name} onChange={event => setName(event.target.value)} maxLength={128} required /></Field>
        <Field className='gap-2'><FieldLabel htmlFor='department-code'>部门编号</FieldLabel>
          <Input id='department-code' value={code} onChange={event => setCode(event.target.value)} maxLength={64} /></Field>
        <Field className='gap-2'><FieldLabel htmlFor='department-parent'>上级部门</FieldLabel>
          <DepartmentTreeSelect id='department-parent' items={parents} value={parentId}
            onValueChange={setParentId} rootLabel='无上级部门' disabled={pending || (!!item && item.parent_id === null && item.name === '总部')} /></Field>
        <Field className='gap-2'><FieldLabel htmlFor='department-manager'>部门负责人</FieldLabel>
          <Select value={managerId} onValueChange={setManagerId}><SelectTrigger id='department-manager' className='w-full'><SelectValue placeholder='不指定负责人' /></SelectTrigger>
            <SelectContent><SelectItem value='none'>不指定负责人</SelectItem>{managers.map(manager => <SelectItem key={manager.id} value={manager.id}>{manager.display_name} · {manager.username}</SelectItem>)}</SelectContent>
          </Select></Field>
      </form>
      <DialogFooter><Button type='button' variant='outline' disabled={pending} onClick={close}>取消</Button>
        <Button type='submit' form='department-form' disabled={pending || !name.trim()}>{pending ? '正在保存…' : '保存'}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}

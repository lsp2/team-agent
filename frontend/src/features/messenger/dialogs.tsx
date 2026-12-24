import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, File, Folder, LoaderCircle, MessageCircle, Plus, Hammer, Search, UserPlus, X } from 'lucide-react'
import { toast } from 'sonner'

import { FileTree, FileTreeFolder } from '@/components/ai-elements/file-tree'
import { EmptyView } from '@/components/empty-view'
import { UsernameAvatar } from '@/components/username-avatar'
import { Badge } from '@/components/ui/badge'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { messengerApi, type Folder as FolderEntry, type Member, type ResourceKind, type ShareSelection } from './api'

const kindLabels: Record<ResourceKind, string> = { agent: '智能体', skill: '技能', file: '平台文件' }
export const ResourceIcon = { agent: Bot, skill: Hammer, file: File }

export function useDebouncedSearch(value: string) {
  const [term, setTerm] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(value), 250)
    return () => window.clearTimeout(timer)
  }, [value])
  return term
}

function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return <div className='relative'><Search className='pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground' />
    <Input className='pl-9' value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} />
  </div>
}

function UserRow({ user, children }: { user: Member; children: ReactNode }) {
  return <Item size='sm' variant='outline' className='min-w-0 flex-nowrap'>
    <UsernameAvatar username={user.display_name} />
    <ItemContent className='min-w-0'>
      <ItemTitle className='max-w-full'><span className='truncate'>{user.display_name}</span>
        {user.owner && <Badge>群主</Badge>}{user.temporary && <Badge variant='secondary'>临时成员</Badge>}
      </ItemTitle>
      <ItemDescription className='truncate'>{user.department_name || user.username}</ItemDescription>
    </ItemContent>
    {children}
  </Item>
}

export function UserPicker({ scope, title, excluded, onSelect, close, pending }: {
  scope: string; title: string; excluded?: Set<string>; onSelect: (user: Member) => void; close: () => void; pending: boolean
}) {
  const [search, setSearch] = useState('')
  const term = useDebouncedSearch(search)
  const users = useQuery({ queryKey: ['messenger', 'users', scope, term],
    queryFn: ({ signal }) => messengerApi.users(term, signal), staleTime: 15_000 })
  const items = (users.data?.items ?? []).filter(user => !excluded?.has(user.id))
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className='max-h-[80dvh] grid-rows-[auto_auto_minmax(0,1fr)]'>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className='sr-only'>{title}</DialogDescription></DialogHeader>
      <SearchInput value={search} onChange={setSearch} placeholder='搜索姓名或账号' />
      <ScrollArea className='min-h-0 min-w-0' viewportClassName='p-1'>
        <div className='space-y-2'>
          {users.isError ? <p className='text-sm text-destructive'>{users.error.message}</p>
            : !users.isPending && !items.length ? <p className='py-6 text-center text-sm text-muted-foreground'>暂无结果</p>
            : items.map(user => <UserRow key={user.id} user={user}>
              <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => onSelect(user)}>选择</Button>
            </UserRow>)}
        </div>
      </ScrollArea>
    </DialogContent>
  </Dialog>
}

export function GroupMembers({ scope, conversationId, userId, close, onDirect }: {
  scope: string; conversationId: string; userId: string; close: () => void; onDirect: (id: string) => void
}) {
  const client = useQueryClient()
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const key = ['messenger', 'members', scope, conversationId]
  const members = useQuery({ queryKey: key, queryFn: ({ signal }) => messengerApi.members(conversationId, signal) })
  const update = useMutation({
    mutationFn: ({ id, remove }: { id: string; remove: boolean }) => remove ? messengerApi.removeMember(conversationId, id) : messengerApi.addMember(conversationId, id),
    onSuccess: () => { void client.invalidateQueries({ queryKey: key }); setAdding(false) },
    onError: error => toast.error(error.message),
  })
  const direct = useMutation({ mutationFn: messengerApi.direct, onSuccess: data => { onDirect(data.id); close() }, onError: error => toast.error(error.message) })
  const all = members.data?.items ?? []
  const filtered = all.filter(user => (user.display_name + ' ' + user.username + ' ' + user.department_name).toLowerCase().includes(search.toLowerCase()))
  return <>
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className='max-h-[80dvh] grid-rows-[auto_auto_minmax(0,1fr)]'>
        <DialogHeader><DialogTitle>群成员 {all.length}</DialogTitle><DialogDescription className='sr-only'>查看和管理部门群成员</DialogDescription></DialogHeader>
        <div className='flex items-center gap-2'>
          <div className='min-w-0 flex-1'><SearchInput value={search} onChange={setSearch} placeholder='搜索成员' /></div>
          {members.data?.can_manage && <Button variant='outline' size='icon' aria-label='添加临时成员' title='添加临时成员' onClick={() => setAdding(true)}><UserPlus /></Button>}
        </div>
        <ScrollArea className='min-h-0 min-w-0' viewportClassName='p-1'>
          <div className='space-y-2'>
            {members.isError ? <p className='text-sm text-destructive'>{members.error.message}</p>
              : !members.isPending && !filtered.length ? <p className='py-6 text-center text-sm text-muted-foreground'>暂无结果</p>
              : filtered.map(user => <UserRow key={user.id} user={user}>
                {user.id !== userId && <Button variant='ghost' size='icon-sm' aria-label='发起私聊' title='发起私聊'
                  disabled={direct.isPending} onClick={() => direct.mutate(user.id)}><MessageCircle /></Button>}
                {members.data?.can_manage && user.temporary && <Button variant='ghost' size='icon-sm' className='text-destructive'
                  aria-label='移除临时成员' title='移除临时成员' disabled={update.isPending} onClick={() => update.mutate({ id: user.id, remove: true })}><X /></Button>}
              </UserRow>)}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
    {adding && <UserPicker scope={scope} title='添加临时成员' excluded={new Set(all.map(user => user.id))} pending={update.isPending}
      onSelect={user => update.mutate({ id: user.id, remove: false })} close={() => setAdding(false)} />}
  </>
}

export function SharePicker({ scope, kinds, onSend, close, pending, title = '分享资源', action = '发送' }: {
  scope: string; kinds: ResourceKind[]; onSend: (share: ShareSelection) => void; close: () => void; pending: boolean; title?: string; action?: string
}) {
  const [kind, setKind] = useState<ResourceKind>(kinds[0])
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string>()
  const [confirming, setConfirming] = useState(false)
  const term = useDebouncedSearch(search.trim())
  const searchReady = !!term && term === search.trim()
  const resources = useQuery({ queryKey: ['messenger', 'share-options', scope, kind, term],
    queryFn: ({ signal }) => messengerApi.shareOptions(kind, term, signal), enabled: searchReady })
  const selectedResource = searchReady ? resources.data?.items.find(resource => resource.id === selected) : undefined
  const hasSelection = !!selectedResource
  const Icon = ResourceIcon[kind]
  function send() {
    if (!selectedResource) return
    if (kind === 'agent' && (selectedResource.knowledge_count ?? 0) > 0) setConfirming(true)
    else onSend({ kind, resource_id: selectedResource.id })
  }
  return <><Dialog open onOpenChange={open => { if (!open && !pending) close() }}>
    <DialogContent className={'h-[32rem] max-h-[80dvh] ' + (kinds.length > 1 ? 'grid-rows-[auto_auto_auto_minmax(0,1fr)_auto]' : 'grid-rows-[auto_auto_minmax(0,1fr)_auto]')}>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className='sr-only'>选择要分享的个人资源</DialogDescription></DialogHeader>
      {kinds.length > 1 && <Tabs value={kind} onValueChange={value => { setKind(value as ResourceKind); setSelected(undefined); setSearch('') }}>
        <TabsList>{kinds.map(item => <TabsTrigger key={item} value={item}>{kindLabels[item]}</TabsTrigger>)}</TabsList>
      </Tabs>}
      <SearchInput value={search} onChange={value => { setSearch(value); setSelected(undefined) }} placeholder={'搜索' + (kinds.length === 1 && kind === 'file' ? '个人网盘文件' : kindLabels[kind])} />
      <ScrollArea className='min-h-0 min-w-0' viewportClassName='p-1 [&>div]:!block'>
        <div className='space-y-2'>
          {!search.trim() ? <EmptyView text='暂无结果' />
            : !searchReady || resources.isPending ? <div className='flex items-center justify-center py-10' role='status'><LoaderCircle className='size-5 animate-spin text-muted-foreground' aria-label='正在搜索' /></div>
            : resources.isError ? <p className='text-sm text-destructive'>{resources.error.message}</p>
            : !resources.data?.items.length ? <EmptyView text='暂无结果' />
            : resources.data?.items.map(resource => <Item key={resource.id} size='sm' variant={selected === resource.id ? 'muted' : 'outline'}
              role='button' tabIndex={0} aria-pressed={selected === resource.id} className='cursor-pointer flex-nowrap'
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelected(resource.id) } }}
              onClick={() => setSelected(resource.id)}>
              <ItemMedia variant='icon'><Icon /></ItemMedia>
              <ItemContent className='min-w-0'><ItemTitle className='max-w-full'><span className='truncate'>{resource.name}</span></ItemTitle>
                {resource.description && <ItemDescription className='line-clamp-2'>{resource.description}</ItemDescription>}
              </ItemContent>
            </Item>)}
        </div>
      </ScrollArea>
      <DialogFooter className='min-h-9'>{hasSelection && <Button disabled={pending} onClick={send}>{action}</Button>}</DialogFooter>
    </DialogContent>
  </Dialog>
    <AlertDialog open={confirming} onOpenChange={setConfirming}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>确认分享智能体及知识库</AlertDialogTitle>
          <AlertDialogDescription>接收者保存智能体时，绑定的个人知识库将转为授权共享，并为接收者及新智能体自动添加读取授权。已有的较高权限保持不变。</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction onClick={() => { if (selectedResource) onSend({ kind, resource_id: selectedResource.id, confirm_knowledge: true }) }}>确认分享</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

const ROOT = '__root__'
const DRAFT = '__draft__'

export function SaveFileDialog({ scope, name, close, pending, onSave, title = '保存到个人网盘', action = '保存', folderSource, allowCreate = true }: {
  scope: string; name: string; close: () => void; pending: boolean;
  onSave: (folder: { folder_id: string | null; new_folder?: string }) => void
  title?: string; action?: string; folderSource?: { key: string[]; load: () => Promise<{ items: FolderEntry[] }> }; allowCreate?: boolean
}) {
  const folders = useQuery({ queryKey: folderSource?.key ?? ['personal-files', 'messenger-save', scope], queryFn: folderSource?.load ?? (({ signal }) => messengerApi.folders(signal)) })
  const [selected, setSelected] = useState(ROOT)
  const [expanded, setExpanded] = useState(new Set([ROOT]))
  const [draft, setDraft] = useState<{ parent: string; name: string } | null>(null)
  const byParent = new Map<string, FolderEntry[]>()
  for (const folder of folders.data?.items ?? []) {
    const key = folder.parent_id || ROOT
    byParent.set(key, [...(byParent.get(key) ?? []), folder])
  }
  function createDraft(parent: string) {
    setDraft({ parent, name: '新建文件夹' })
    setExpanded(previous => new Set([...previous, parent]))
    setSelected(DRAFT)
  }
  function node(id: string, label: string): ReactNode {
    const folder = <FileTreeFolder path={id} name={label}>
      {(byParent.get(id) ?? []).map(folder => node(folder.id, folder.name))}
      {draft?.parent === id && <div className='flex items-center gap-1 px-2 py-1'>
        <Folder className='size-4 shrink-0 text-muted-foreground' />
        <Input autoFocus className='h-7 min-w-0' value={draft.name} maxLength={255}
          onFocus={event => event.currentTarget.select()} onClick={() => setSelected(DRAFT)}
          onChange={event => setDraft({ parent: id, name: event.target.value })} />
      </div>}
    </FileTreeFolder>
    if (!allowCreate) return <div key={id}>{folder}</div>
    return <ContextMenu key={id}>
      <ContextMenuTrigger asChild><div>{folder}</div></ContextMenuTrigger>
      <ContextMenuContent><ContextMenuItem onSelect={() => createDraft(id)}>新建文件夹</ContextMenuItem></ContextMenuContent>
    </ContextMenu>
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) close() }}>
    <DialogContent className='max-h-[80dvh] grid-rows-[auto_auto_minmax(0,1fr)_auto]'>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className='truncate'>{name}</DialogDescription></DialogHeader>
      <div className='flex items-center justify-between gap-2'>
        <span className='text-sm text-muted-foreground'>{action === '移动' ? '选择目标目录' : '选择保存目录'}</span>
        {allowCreate && <Button variant='outline' size='sm' disabled={selected === DRAFT} onClick={() => createDraft(selected)}><Plus />新建文件夹</Button>}
      </div>
      <ScrollArea className='min-h-0 min-w-0' viewportClassName='p-1'>
        {folders.isError ? <p className='text-sm text-destructive'>{folders.error.message}</p>
          : <FileTree expanded={expanded} onExpandedChange={setExpanded} selectedPath={selected} onSelect={setSelected}>
            {node(ROOT, '家目录')}
          </FileTree>}
      </ScrollArea>
      <DialogFooter><Button disabled={pending || folders.isPending || folders.isError || (selected === DRAFT && !draft?.name.trim())}
        onClick={() => onSave(selected === DRAFT && draft
          ? { folder_id: draft.parent === ROOT ? null : draft.parent, new_folder: draft.name.trim() }
          : { folder_id: selected === ROOT ? null : selected })}>{action}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}

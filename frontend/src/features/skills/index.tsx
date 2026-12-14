import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { FileArchive, Link2, Plus, Share2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { ResourceCreator } from '@/components/username-avatar'
import { StatusBadge } from '@/components/status-badge'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AgentSkillGroups } from './agent-skill-groups'
import { skillsApi, type SkillSummary } from './api'

export function SkillsPage({ scope, canWrite, canShare, canManage }: {
  scope: string; canWrite: boolean; canShare: boolean; canManage: boolean
}) {
  const client = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)
  const [tab, setTab] = useState('personal')
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [url, setUrl] = useState('')
  const [file, setFile] = useState<File>()
  const [opened, setOpened] = useState<SkillSummary>()
  const [removing, setRemoving] = useState<SkillSummary>()
  const hub = tab === 'hub'
  const library = hub ? 'hub' : 'personal'
  const list = useQuery({
    queryKey: ['skills', scope, library, hub ? 'all' : filter],
    queryFn: () => skillsApi.list(hub ? 'all' : filter, library),
    enabled: tab !== 'agents',
  })
  const detail = useQuery({
    queryKey: ['skill-detail', scope, opened?.id],
    queryFn: () => skillsApi.detail(opened!.id),
    enabled: !!opened,
  })
  const mutation = useMutation({
    mutationFn: ({ run }: { run: () => Promise<unknown>; message: string }) => run(),
    onSuccess: (_, { message }) => {
      for (const key of ['skills', 'agents', 'skill-agents', 'skill-agent-bindings', 'approvals', 'chat']) {
        void client.invalidateQueries({ queryKey: [key] })
      }
      toast.success(message)
    },
    onError: (error) => toast.error(error.message),
  })
  function importUrl(event: FormEvent) {
    event.preventDefault()
    mutation.mutate({ run: () => skillsApi.importUrl(url.trim()), message: '已导入个人库' }, { onSuccess: () => setUrl('') })
  }
  function importFile() {
    if (!file) return
    mutation.mutate({ run: () => skillsApi.importFile(file), message: '已导入个人库' }, {
      onSuccess: () => { setFile(undefined); if (fileInput.current) fileInput.current.value = '' },
    })
  }

  const term = search.trim().toLocaleLowerCase()
  const rows = (list.data?.items ?? []).filter(skill =>
    !hub || !term || [skill.name, skill.description, skill.creator_username].some(value => value?.toLocaleLowerCase().includes(term)),
  )

  return <Tabs value={tab} onValueChange={setTab}>
    <TabsList aria-label='技能视图'>
      <TabsTrigger value='personal'>个人库</TabsTrigger>
      <TabsTrigger value='hub'>SkillHub</TabsTrigger>
      <TabsTrigger value='agents'>智能体分组</TabsTrigger>
    </TabsList>
    <TabsContent value={library} className='mt-4 space-y-4'>
      {!hub && canWrite && <div className='grid gap-3 md:grid-cols-2'>
        <form onSubmit={importUrl}><Field>
          <FieldLabel htmlFor='skill-url'>从 URL 导入</FieldLabel>
          <div className='flex gap-2'>
            <Input id='skill-url' type='url' value={url} onChange={e => setUrl(e.target.value)} placeholder='https://…/SKILL.md' required />
            <Button type='submit' disabled={mutation.isPending || !url.trim()}><Link2 />导入</Button>
          </div>
        </Field></form>
        <Field>
          <FieldLabel htmlFor='skill-file'>上传 ZIP 或 Markdown</FieldLabel>
          <div className='flex gap-2'>
            <Input id='skill-file' ref={fileInput} type='file' accept='.zip,.md,application/zip,text/markdown' onChange={e => setFile(e.target.files?.[0])} />
            <Button type='button' disabled={mutation.isPending || !file} onClick={importFile}><FileArchive />导入</Button>
          </div>
        </Field>
      </div>}
      <div className='flex flex-wrap items-center gap-2'>
        {hub
          ? <Input className='h-8 w-64' aria-label='搜索 SkillHub' placeholder='搜索技能、描述或创建者' value={search} onChange={e => setSearch(e.target.value)} />
          : <TableFilter label='内置筛选' allLabel='全部技能' options={{ builtin: '内置', tenant: '非内置' }} value={filter} onChange={setFilter} />}
        <TableRefresh busy={list.isFetching} refresh={() => void list.refetch()} />
      </div>
      {list.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载技能…</p>}
      {list.isError && <Alert variant='destructive'><AlertDescription>{list.error.message}</AlertDescription></Alert>}
      {list.isSuccess && <Table aria-label={hub ? 'SkillHub' : '个人库'}>
        <TableHeader><TableRow><TableHead>技能名称</TableHead><TableHead>创建者</TableHead><TableHead>使用情况</TableHead><TableHead className='text-right'>操作</TableHead></TableRow></TableHeader>
        <TableBody>
          {rows.map(skill => <TableRow key={skill.id}>
            <TableCell className='min-w-48'>
              <div className='flex items-center gap-2'>
                <Button variant='link' size='sm' className='h-auto max-w-full whitespace-normal p-0 text-start text-foreground' onClick={() => setOpened(skill)}>{skill.name}</Button>
                {skill.is_builtin && <Badge variant='outline'>内置</Badge>}
              </div>
              {skill.description && <p className='max-w-md truncate text-sm text-muted-foreground'>{skill.description}</p>}
            </TableCell>
            <TableCell><ResourceCreator username={skill.creator_username} /></TableCell>
            <TableCell><StatusBadge tone={skill.used ? 'success' : 'neutral'}>{skill.used ? '已绑定' : '未使用'}</StatusBadge></TableCell>
            <TableCell><div className='flex flex-wrap items-center justify-end gap-2'>
              {hub && (skill.is_added ? <Badge variant='secondary'>已添加</Badge> : canWrite && <Button size='sm' variant='outline' disabled={mutation.isPending}
                onClick={() => mutation.mutate({ run: () => skillsApi.addToLibrary(skill.id), message: '已添加到个人库' })}><Plus />添加到个人库</Button>)}
              {!hub && canWrite && canShare && !skill.is_builtin && <Button size='sm' variant='outline' disabled={mutation.isPending}
                onClick={() => mutation.mutate({ run: () => skillsApi.publish(skill.id), message: '已共享到 SkillHub' })}><Share2 />共享</Button>}
              {skill.can_delete && (canWrite || canManage) && <Button size='icon-sm' variant='destructive' aria-label={'删除 ' + skill.name}
                disabled={mutation.isPending} onClick={() => setRemoving(skill)}><Trash2 /></Button>}
            </div></TableCell>
          </TableRow>)}
          {!rows.length && <TableRow><TableCell colSpan={4} className='h-24 text-center text-muted-foreground'>暂无结果</TableCell></TableRow>}
        </TableBody>
      </Table>}
    </TabsContent>
    <TabsContent value='agents' className='mt-4'><AgentSkillGroups scope={scope} canWrite={canWrite} /></TabsContent>
    {removing && <DeleteConfirmation title='删除技能' name={removing.name}
      consequence='当前引用此技能的智能体将解除绑定。' close={() => setRemoving(undefined)}
      remove={() => mutation.mutateAsync({ run: () => skillsApi.remove(removing.id), message: '已删除技能' }).then(() => undefined)} />}
    {opened && <Dialog open onOpenChange={open => { if (!open) setOpened(undefined) }}>
      <DialogContent className='flex max-h-[85vh] flex-col sm:max-w-3xl'>
        <DialogHeader><DialogTitle>{opened.name}</DialogTitle><DialogDescription>{opened.description || '技能正文'}</DialogDescription></DialogHeader>
        <ScrollArea className='pr-3' viewportClassName='!h-auto max-h-[calc(85dvh-8rem)]'>
          {detail.isPending && <p role='status'>正在加载技能正文…</p>}
          {detail.isError && <Alert variant='destructive'><AlertDescription>{detail.error.message}</AlertDescription></Alert>}
          {detail.data && <pre className='whitespace-pre-wrap rounded-md bg-muted p-4 text-xs leading-5'>{detail.data.content}</pre>}
        </ScrollArea>
      </DialogContent>
    </Dialog>}
  </Tabs>
}

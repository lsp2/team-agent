import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { CircleCheck, FileArchive, Link2, Plus, Share2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { formatTableDate } from '@/lib/table-date'
import { UserDisplay } from '@/components/user-display'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentSkillGroups } from './agent-skill-groups'
import { SkillDetailLink } from './skill-detail-link'
import { SkillSourceBadge } from './skill-source-badge'
import { skillsApi, type PublishCheck, type SkillSummary } from './api'

export function SkillsPage({ scope, canWrite, canShare, canManage }: {
  scope: string; canWrite: boolean; canShare: boolean; canManage: boolean
}) {
  const client = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)
  const shareTrigger = useRef<HTMLButtonElement>(null)
  const [tab, setTab] = useState('personal')
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [url, setUrl] = useState('')
  const [file, setFile] = useState<File>()
  const [sharing, setSharing] = useState<{ skill: SkillSummary; check: PublishCheck }>()
  const [removing, setRemoving] = useState<SkillSummary>()
  const hub = tab === 'hub'
  const library = hub ? 'hub' : 'personal'
  const personal = useSkillSection(scope, '个人库', tab === 'personal', filter)
  const own = useSkillSection(scope, '我发布的', hub, 'all', 'mine', search)
  const team = useSkillSection(scope, '团队发布的', hub, 'all', 'others', search)
  const sections = hub ? [own, team] : [personal]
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
  const shareCheck = useMutation({
    mutationFn: (skill: SkillSummary) => skillsApi.checkPublish(skill.id),
    onSuccess: (check, skill) => setSharing({ skill, check }),
    onError: error => toast.error(error.message),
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
          ? <Input className='h-8 w-64' aria-label='搜索 SkillHub' placeholder='搜索技能、描述或创建者' maxLength={128} value={search} onChange={e => setSearch(e.target.value)} />
          : <TableFilter label='内置筛选' allLabel='全部技能' options={{ builtin: '内置', tenant: '非内置' }} value={filter} onChange={setFilter} />}
        <TableRefresh busy={sections.some(section => section.query.isFetching)}
          refresh={() => { void Promise.all(sections.map(section => section.query.refetch())) }} />
      </div>
      {sections.map(section => <section key={section.title} className='space-y-2'>
        {hub && <h2 className='text-sm font-medium'>{section.title}</h2>}
        {section.query.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载技能…</p>}
        {section.query.isError && <Alert variant='destructive'><AlertDescription>{section.query.error.message}</AlertDescription></Alert>}
        {section.query.isSuccess && <Table aria-label={section.title}>
          <TableHeader><TableRow><TableHead>技能名称</TableHead><TableHead>创建者</TableHead><TableHead>创建时间</TableHead><TableHead>绑定智能体</TableHead><TableHead className='w-px whitespace-nowrap text-right'>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            {section.query.data.items.map(skill => <TableRow key={skill.id}>
              <TableCell className='min-w-48'>
                <div className='flex items-center gap-2'>
                  {section === team && skill.is_added && (
                    <Tooltip>
                      <TooltipTrigger asChild><span role='img' aria-label='已添加到个人库' tabIndex={0}>
                        <CircleCheck className='size-4 text-emerald-700 dark:text-emerald-300' aria-hidden='true' />
                      </span></TooltipTrigger>
                      <TooltipContent>已添加到个人库</TooltipContent>
                    </Tooltip>
                  )}
                  <SkillDetailLink scope={scope} skill={skill} />
                  {skill.is_builtin && <SkillSourceBadge isBuiltin />}
                  {!hub && skill.from_skillhub && <Badge variant='secondary'>来自 SkillHub</Badge>}
                </div>
                {skill.description && <p className='max-w-md truncate text-sm text-muted-foreground'>{skill.description}</p>}
              </TableCell>
              <TableCell><UserDisplay user={skill.creator} fallbackUsername={skill.creator_username} /></TableCell>
              <TableCell className='whitespace-nowrap'><time dateTime={skill.created_at}>{formatTableDate(skill.created_at)}</time></TableCell>
              <TableCell className='tabular-nums'>{skill.bound_agents}</TableCell>
              <TableCell className='whitespace-nowrap'><div className='flex items-center justify-end gap-2'>
                {hub && !skill.is_added && canWrite && <Button size='sm' variant='outline' disabled={mutation.isPending}
                  onClick={() => mutation.mutate({ run: () => skillsApi.addToLibrary(skill.id), message: '已添加到个人库' })}><Plus />添加到个人库</Button>}
                {!hub && canWrite && canShare && !skill.is_builtin && !skill.from_skillhub && <Button size='icon-sm' variant='outline'
                  aria-label={'共享 ' + skill.name} title='共享到 SkillHub'
                  disabled={mutation.isPending || shareCheck.isPending} onClick={event => {
                    shareTrigger.current = event.currentTarget
                    shareCheck.mutate(skill)
                  }}><Share2 /></Button>}
                {skill.can_delete && (canWrite || canManage) && <Button size='icon-sm' variant='destructive' aria-label={'删除 ' + skill.name}
                  disabled={mutation.isPending} onClick={() => setRemoving(skill)}><Trash2 /></Button>}
              </div></TableCell>
            </TableRow>)}
            {!section.query.data.items.length && <TableRow><TableCell colSpan={5} className='h-24 text-center text-muted-foreground'>暂无结果</TableCell></TableRow>}
          </TableBody>
        </Table>}
        <TablePagination {...section.paging} pageCount={tablePageCount(section.query.data?.total, section.paging.pageSize)}
          pending={section.query.isFetching} />
      </section>)}
    </TabsContent>
    <TabsContent value='agents' className='mt-4'><AgentSkillGroups scope={scope} /></TabsContent>
    {sharing && <AlertDialog open onOpenChange={open => { if (!open && !mutation.isPending) setSharing(undefined) }}>
      <AlertDialogContent onCloseAutoFocus={event => {
        event.preventDefault()
        shareTrigger.current?.focus()
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{sharing.check.status === 'duplicate' ? '覆盖 SkillHub 同名技能'
            : sharing.check.status === 'blocked' ? '无法共享到 SkillHub' : '共享到 SkillHub'}</AlertDialogTitle>
          <AlertDialogDescription>
            {sharing.check.status === 'duplicate'
              ? `SkillHub 已有你发布的同名技能「${sharing.check.conflict_name ?? sharing.skill.name}」，共享将用当前个人技能覆盖 SkillHub 中的现有技能。`
              : sharing.check.status === 'blocked'
                ? `当前技能与 SkillHub 中他人发布的「${sharing.check.conflict_name ?? sharing.skill.name}」同名，无法共享。`
                : `名称检查通过。共享后，同一租户的成员可以使用「${sharing.skill.name}」。`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {sharing.check.status === 'blocked'
            ? <AlertDialogCancel asChild><Button variant='outline'>知道了</Button></AlertDialogCancel>
            : <>
              <AlertDialogCancel asChild><Button variant='outline' disabled={mutation.isPending}>取消</Button></AlertDialogCancel>
              <Button disabled={mutation.isPending} onClick={() => mutation.mutate({
                run: () => skillsApi.publish(sharing.skill.id, sharing.check.status === 'duplicate'),
                message: sharing.check.status === 'duplicate' ? '已覆盖 SkillHub 同名技能' : '已共享到 SkillHub',
              }, { onSuccess: () => setSharing(undefined) })}>
                {mutation.isPending ? '处理中…' : sharing.check.status === 'duplicate' ? '确认覆盖并共享' : '确认共享'}
              </Button>
            </>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
    {removing && <DeleteConfirmation title='删除技能' name={removing.name}
      consequence='当前引用此技能的智能体将解除绑定。' close={() => setRemoving(undefined)}
      remove={() => mutation.mutateAsync({ run: () => skillsApi.remove(removing.id), message: '已删除技能' }).then(() => undefined)} />}
  </Tabs>
}

function useSkillSection(scope: string, title: string, enabled: boolean, filter: string, publisher?: string, q = '') {
  const paging = useServerTablePage(filter + ':' + q)
  const query = useQuery({
    queryKey: ['skills', scope, publisher ?? 'personal', filter, q, paging.offset, paging.pageSize],
    queryFn: () => skillsApi.list(filter, publisher ? 'hub' : 'personal', {
      q, offset: String(paging.offset), limit: String(paging.pageSize), ...(publisher ? { publisher } : {}),
    }),
    enabled,
  })
  return { title, paging, query }
}

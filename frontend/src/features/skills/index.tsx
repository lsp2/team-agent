import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { FileArchive, Link2 } from 'lucide-react'
import { toast } from 'sonner'
import { LoadingIndicator } from '@/components/loading-indicator'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { TableEmptyState } from '@/components/table-empty-state'
import { CardGrid } from '@/components/card-grid'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { FileInput } from '@/components/ui/file-input'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { SkillCard } from './skill-card'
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
  const team = useSkillSection(scope, '他人发布的', hub, 'all', 'others', search)
  const sections = hub ? [own, team] : [personal]
  const mutation = useMutation({
    mutationFn: ({ run }: { run: () => Promise<unknown>; message: string }) => run(),
    onSuccess: (_, { message }) => {
      for (const key of ['skills', 'agents', 'approvals', 'chat']) {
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

  return <Tabs value={tab} onValueChange={setTab} className='w-full min-w-0'>
    <TabsList aria-label='技能视图'>
      <TabsTrigger value='personal'>个人库</TabsTrigger>
      <TabsTrigger value='hub'>SkillHub</TabsTrigger>
    </TabsList>
    <TabsContent value={library} className='mt-4 min-w-0 space-y-4'>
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
            <FileInput id='skill-file' ref={fileInput} file={file} accept='.zip,.md,application/zip,text/markdown' onChange={e => setFile(e.target.files?.[0])} />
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
      {sections.map(section => <section key={section.title} className='min-w-0 space-y-2'>
        {hub && <h2 className='text-sm font-medium'>{section.title}</h2>}
        {section.query.isPending && <LoadingIndicator compact={hub} label={'正在加载' + section.title} />}
        {section.query.isError && <Alert variant='destructive'><AlertDescription>{section.query.error.message}</AlertDescription></Alert>}
        {section.query.isSuccess && (section.query.data.items.length ? (
          <CardGrid label={section.title}>
            {section.query.data.items.map(skill => (
              <SkillCard key={skill.id} queryPrefix={['skills', scope]} skill={skill} hub={hub} showAdded={section === team}
                busy={mutation.isPending || shareCheck.isPending}
                canAdd={hub && !skill.is_added && canWrite}
                canShare={!hub && canWrite && canShare && !skill.is_builtin && !skill.from_skillhub && !skill.from_share}
                canDelete={skill.can_delete && (canWrite || canManage)}
                onAdd={() => mutation.mutate({ run: () => skillsApi.addToLibrary(skill.id), message: '已添加到个人库' })}
                onShare={button => { shareTrigger.current = button; shareCheck.mutate(skill) }}
                onRemove={() => setRemoving(skill)} />
            ))}
          </CardGrid>
        ) : <TableEmptyState />)}
        <TablePagination {...section.paging} pageCount={tablePageCount(section.query.data?.total, section.paging.pageSize)}
          pending={section.query.isFetching} />
      </section>)}
    </TabsContent>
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

import { useQuery } from '@tanstack/react-query'
import { useDeferredValue, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { getLibraries, libraryPath, request, type LibraryDocument } from '@/features/knowledge/api'
import { personalFiles } from '@/features/personal-files/api'
import { UploadPanel, type CompletedUpload } from '@/features/uploads/upload-panel'
import type { Direction } from './api'
import type { Mutate } from './experience-dialog'
import { Picker, TextField, type Choice } from './fields'

export function LearningDialog({ agents, directions, scope, canUpload, canReadFiles, canReadKnowledge, mutate, busy, close }: {
  agents: Choice[]; directions: Direction[]; scope: string; canUpload: boolean; canReadFiles: boolean
  canReadKnowledge: boolean; mutate: Mutate; busy: boolean; close: () => void
}) {
  const form = useId()
  const [kind, setKind] = useState(canUpload ? 'upload' : canReadFiles ? 'personal' : 'knowledge')
  const [agentId, setAgentId] = useState('')
  const [direction, setDirection] = useState('none')
  const [libraryId, setLibraryId] = useState('')
  const [sourceId, setSourceId] = useState('')
  const [search, setSearch] = useState('')
  const [upload, setUpload] = useState<CompletedUpload>()
  const term = useDeferredValue(search.trim())
  const libraries = useQuery({
    queryKey: ['evolution', scope, 'learning-libraries'],
    queryFn: async ({ signal }) => {
      const items = []
      for (let offset = 0; ; ) {
        const page = await getLibraries({ visibility: 'all', q: '', offset }, signal)
        items.push(...page.items)
        offset += page.limit
        if (offset >= page.total) return items
      }
    },
    enabled: kind === 'knowledge',
  })
  const documents = useQuery({
    queryKey: ['evolution', scope, 'learning-documents', libraryId, term],
    queryFn: ({ signal }) => request<{ items: LibraryDocument[] }>(
      libraryPath(libraryId) + '/documents?' + new URLSearchParams({ q: term }), { signal }),
    enabled: kind === 'knowledge' && Boolean(libraryId),
  })
  const personal = useQuery({
    queryKey: ['evolution', scope, 'learning-files', term],
    queryFn: ({ signal }) => personalFiles.mentions(term, signal),
    enabled: kind === 'personal',
  })
  const choices = kind === 'personal' ? personal : documents
  const fileId = kind === 'upload' ? upload?.id : sourceId
  const sourceChoices = [
    ...(canUpload ? [{ id: 'upload', name: '上传文件' }] : []),
    ...(canReadFiles ? [{ id: 'personal', name: '个人文件' }] : []),
    ...(canReadKnowledge ? [{ id: 'knowledge', name: '知识库文档' }] : []),
  ]

  async function submit() {
    if (!fileId || !agentId) return
    if (await mutate('/learning', { agent_id: agentId, direction_id: direction === 'none' ? null : direction,
      kind, source_id: fileId, ...(kind === 'knowledge' ? { library_id: libraryId } : {}) }, '已加入学习队列')) close()
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}>
    <DialogContent className='sm:max-w-xl' showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>新建学习任务</DialogTitle>
        <DialogDescription>从资料中提炼供人工审核的个人经验。</DialogDescription>
      </DialogHeader>
      <ScrollArea viewportClassName='!h-auto max-h-[58vh] p-1.5'>
        <form id={form} className='grid gap-4' onSubmit={(event) => { event.preventDefault(); void submit() }}>
          <Picker label='目标智能体' value={agentId} set={setAgentId} items={agents} required disabled={busy} />
          <Picker label='学习方向' value={direction} set={setDirection}
            items={[{ id: 'none', name: '未指定' }, ...directions.map((item) => ({
              id: item.id, name: item.business ? item.business + ' · ' + item.name : item.name,
            }))]} disabled={busy} />
          <Picker label='资料来源' value={kind} set={(value) => { setKind(value); setSourceId(''); setSearch('') }}
            items={sourceChoices} required disabled={busy} />
          {kind === 'upload' && <UploadPanel scope={scope + ':evolution'} onComplete={setUpload} />}
          {kind === 'upload' && upload && <p className='break-all text-sm text-muted-foreground'>{upload.name}</p>}
          {kind === 'knowledge' && <Picker label='知识库' value={libraryId} set={(id) => {
            setLibraryId(id); setSourceId(''); setSearch('')
          }} items={libraries.data ?? []} required disabled={busy} placeholder={libraries.isError ? '知识库加载失败' : '选择知识库'} />}
          {(kind === 'personal' || (kind === 'knowledge' && libraryId)) && <>
            <TextField label='搜索文件名' value={search} set={(value) => { setSearch(value); setSourceId('') }} max={100} disabled={busy} />
            <Picker label='文件' value={sourceId} set={setSourceId} required disabled={busy}
              placeholder={choices.isError ? '文件加载失败' : choices.isPending ? '正在加载' : '选择文件'}
              items={(choices.data?.items ?? []).slice(0, 50).map((item) => ({
                id: item.id, name: item.name + ('location' in item ? ' · ' + item.location : ''),
              }))} />
          </>}
        </form>
      </ScrollArea>
      <DialogFooter>
        <Button variant='outline' disabled={busy} onClick={close}>取消</Button>
        <Button type='submit' form={form} disabled={busy || !fileId || !agentId}>开始学习</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

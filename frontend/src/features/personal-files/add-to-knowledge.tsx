import { useQuery } from '@tanstack/react-query'
import { Folder, Home } from 'lucide-react'
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { FileTree, FileTreeFile, FileTreeFolder } from '@/components/ai-elements/file-tree'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { getWritableLibraries, importPersonalFile, libraryPath, request, type Folder as KnowledgeFolder } from '@/features/knowledge/api'
import type { Entry } from './api'

const ROOT = 'root'

export function AddToKnowledgeDialog({ file, close }: { file: Entry; close: () => void }) {
  const form = useId()
  const [libraryId, setLibraryId] = useState<string>()
  const [folderId, setFolderId] = useState<string>()
  const [saving, setSaving] = useState(false)
  const libraries = useQuery({
    queryKey: ['personal-files', 'writable-knowledge'],
    queryFn: ({ signal }) => getWritableLibraries(signal),
    staleTime: 0,
  })
  const folders = useQuery({
    queryKey: ['personal-files', 'knowledge-folders', libraryId],
    queryFn: ({ signal }) => request<{ items: KnowledgeFolder[] }>(libraryPath(libraryId!) + '/folders', { signal }),
    enabled: Boolean(libraryId),
    staleTime: 0,
  })
  const children = new Map<string | null, KnowledgeFolder[]>()
  for (const folder of folders.data?.items ?? []) {
    const siblings = children.get(folder.parent_id) ?? []
    siblings.push(folder)
    children.set(folder.parent_id, siblings)
  }

  function tree(parent: string | null): ReactNode {
    return (children.get(parent) ?? []).map((folder) => children.has(folder.id)
      ? <FileTreeFolder key={folder.id} path={folder.id} name={folder.name}>{tree(folder.id)}</FileTreeFolder>
      : <FileTreeFile key={folder.id} path={folder.id} name={folder.name} icon={<Folder className='size-4' />} />)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!libraryId || !folderId || saving || !folders.isSuccess) return
    setSaving(true)
    try {
      await importPersonalFile(libraryId, file.id, folderId === ROOT ? null : folderId)
      toast.success('已添加到知识库')
      close()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '暂时无法添加到知识库')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) close() }}>
      <DialogContent showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>添加到知识库</DialogTitle>
          <DialogDescription className='break-words'>{file.name}</DialogDescription>
        </DialogHeader>
        <form id={form} onSubmit={(event) => void submit(event)} className='grid min-w-0 gap-4'>
          <Field className='gap-2'>
            <FieldLabel htmlFor={form + '-library'}>知识库</FieldLabel>
            {libraries.isPending ? <Skeleton className='h-9' /> : libraries.isError
              ? <Button type='button' variant='outline' onClick={() => void libraries.refetch()}>重新加载知识库</Button>
              : <Select value={libraryId} onValueChange={(id) => { setLibraryId(id); setFolderId(undefined) }}
                disabled={saving || !libraries.data?.length}>
                <SelectTrigger id={form + '-library'} className='w-full'>
                  <SelectValue placeholder={libraries.data?.length ? '选择知识库' : '暂无可写知识库'} />
                </SelectTrigger>
                <SelectContent>{libraries.data?.map((library) =>
                  <SelectItem key={library.id} value={library.id}>{library.name}</SelectItem>)}</SelectContent>
              </Select>}
          </Field>
          {libraryId && <FieldSet className='gap-2' disabled={saving}>
            <FieldLegend variant='label' className='mb-0'>目标目录</FieldLegend>
            {folders.isPending ? <Skeleton className='h-14' /> : folders.isError
              ? <Button type='button' variant='outline' onClick={() => void folders.refetch()}>重新加载目录</Button>
              : <ScrollArea viewportClassName='!h-auto max-h-56 p-1.5'>
                <FileTree key={libraryId} className='font-sans' aria-label='知识库目录'
                  selectedPath={folderId} onSelect={setFolderId}>
                  <FileTreeFile path={ROOT} name='根目录' icon={<Home className='size-4' />} />
                  {tree(null)}
                </FileTree>
              </ScrollArea>}
          </FieldSet>}
        </form>
        <DialogFooter>
          <Button type='button' variant='outline' disabled={saving} onClick={close}>取消</Button>
          <Button type='submit' form={form} disabled={!libraryId || !folderId || saving || !folders.isSuccess}>
            {saving ? '正在添加…' : '添加'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

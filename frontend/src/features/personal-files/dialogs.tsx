import { useId, useState, type FormEvent } from 'react'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { Entry } from './api'

export const ROOT = 'root'

export function folderChain(folders: Map<string, Entry>, id: string | null) {
  const parts: Entry[] = []
  let current = id
  while (current) {
    const folder = folders.get(current)
    if (!folder || parts.some((part) => part.id === folder.id)) break
    parts.unshift(folder)
    current = folder.parent_id
  }
  return parts
}

export type Operation =
  | { kind: 'new' }
  | { kind: 'rename'; item: Entry }
  | { kind: 'move' | 'delete'; ids: string[] }

export function FileDialog({ operation, folders, parent, busy, close, save }: {
  operation: Operation
  folders: Map<string, Entry>
  parent: string | null
  busy: boolean
  close: () => void
  save: (value?: string) => void
}) {
  const id = useId()
  const [name, setName] = useState(operation.kind === 'rename' ? operation.item.name : '')
  const [destination, setDestination] = useState(parent ?? ROOT)
  const title = operation.kind === 'new' ? '新建文件夹' : operation.kind === 'rename' ? '重命名' : '移动项目'

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!busy) save(operation.kind === 'move' ? destination : name)
  }

  if (operation.kind === 'delete') {
    return (
      <AlertDialog open onOpenChange={(open) => { if (!open && !busy) close() }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除 {operation.ids.length} 个项目</AlertDialogTitle>
            <AlertDialogDescription>所选文件和文件夹中的全部内容都将删除。此操作无法撤销。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild><Button variant='outline' disabled={busy}>取消</Button></AlertDialogCancel>
            <Button variant='destructive' disabled={busy} onClick={() => save()}>删除</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    )
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className='sr-only'>{operation.kind === 'move' ? '选择目标文件夹' : '输入名称'}</DialogDescription>
        </DialogHeader>
        <form id={id} onSubmit={submit}>
          {operation.kind === 'move' ? (
            <Field className='gap-2'>
              <FieldLabel htmlFor={id + '-target'}>移动到</FieldLabel>
              <Select value={destination} onValueChange={setDestination} disabled={busy}>
                <SelectTrigger id={id + '-target'} className='w-full'><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ROOT}>根目录</SelectItem>
                  {[...folders.values()]
                    .filter((folder) => folderChain(folders, folder.id).every((part) => !operation.ids.includes(part.id)))
                    .map((folder) => <SelectItem key={folder.id} value={folder.id}>
                      {folderChain(folders, folder.id).map((part) => part.name).join(' / ')}
                    </SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
          ) : (
            <Field className='gap-2'>
              <FieldLabel htmlFor={id + '-name'}>名称</FieldLabel>
              <Input id={id + '-name'} value={name} onChange={(event) => setName(event.target.value)} required maxLength={255} disabled={busy} />
            </Field>
          )}
        </form>
        <DialogFooter>
          <Button type='button' variant='outline' disabled={busy} onClick={close}>取消</Button>
          <Button type='submit' form={id} disabled={busy}>{operation.kind === 'move' ? '移动' : '保存'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

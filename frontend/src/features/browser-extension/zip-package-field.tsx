import { FileArchive, Upload, X } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export function ZipPackageField({ file, fileLimit, label = '扩展压缩包', onFileChange, status }: {
  file: File | null
  fileLimit: number
  label?: string
  onFileChange: (file: File | null) => void
  status?: string
}) {
  const id = useId()
  const picker = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const disabled = status !== undefined

  function select(files: FileList | null) {
    const next = files?.item(0)
    if (!next) return
    if (files?.length !== 1 || !next.name.toLowerCase().endsWith('.zip') || !next.size || next.size > fileLimit) {
      const limit = fileLimit >= 1024 ** 2 ? fileLimit / 1024 ** 2 + ' MiB' : fileLimit / 1024 + ' KiB'
      toast.error('请选择一个不超过 ' + limit + ' 的 ZIP 扩展包')
      return
    }
    onFileChange(next)
  }

  return (
    <Field className='gap-2'>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input ref={picker} id={id} type='file' accept='.zip,application/zip' className='hidden' disabled={disabled}
        onChange={(event) => { select(event.currentTarget.files); event.currentTarget.value = '' }} />
      <Empty className={cn('gap-3 border p-4 md:p-5', dragging && 'border-primary bg-accent')}
        onDragEnter={(event) => { event.preventDefault(); dragDepth.current++; if (!disabled) setDragging(true) }}
        onDragLeave={(event) => { event.preventDefault(); if (--dragDepth.current <= 0) setDragging(false) }}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = disabled ? 'none' : 'copy' }}
        onDrop={(event) => {
          event.preventDefault(); dragDepth.current = 0; setDragging(false)
          if (!disabled) select(event.dataTransfer.files)
        }}>
        <EmptyHeader>
          <EmptyMedia variant='icon'>{file ? <FileArchive /> : <Upload />}</EmptyMedia>
          <EmptyTitle className='max-w-full break-all text-sm'>{file?.name ?? '将 ZIP 压缩包拖到这里'}</EmptyTitle>
        </EmptyHeader>
        <div className='flex flex-wrap justify-center gap-2'>
          <Button type='button' size='sm' variant='outline' disabled={disabled} onClick={() => picker.current?.click()}>
            {file ? '更换文件' : '选择文件'}
          </Button>
          {file && <Button type='button' size='icon-sm' variant='ghost' disabled={disabled} aria-label='移除文件'
            onClick={() => onFileChange(null)}><X /></Button>}
        </div>
        {status && <p role='status' className='text-sm text-muted-foreground'>{status}</p>}
      </Empty>
    </Field>
  )
}

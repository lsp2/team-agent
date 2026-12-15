import { FileArchive, Upload, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { createRecord, getUpload, initiateUpload, MAX_UPLOAD_SIZE, uploadFileParts, type ResumeRecord } from '@/features/uploads/upload-api'
import { browserApi, type BrowserRelease } from './api'

export function BrowserReleaseDrawer({ version, close, onPublished, extensionName = "浏览器操作扩展", uploadPackage, packageDescription, fileLimit = MAX_UPLOAD_SIZE }: {
  version: string
  close: () => void
  onPublished: (release: BrowserRelease) => void
  extensionName?: string
  fileLimit?: number
  packageDescription?: string
  uploadPackage?: (file: File, version: string, description: string, signal: AbortSignal) => Promise<BrowserRelease>
}) {
  const id = useId()
  const picker = useRef<HTMLInputElement>(null)
  const stagedUpload = useRef<ResumeRecord | undefined>(undefined)
  const transfer = useRef<AbortController | null>(null)
  const dragDepth = useRef(0)
  const [file, setFile] = useState<File | null>(null)
  const [description, setDescription] = useState('')
  const [dragging, setDragging] = useState(false)
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState<number>()

  useEffect(() => () => transfer.current?.abort(), [])

  function select(files: FileList | null) {
    const next = files?.item(0)
    if (!next) return
    if (files?.length !== 1 || !next.name.toLowerCase().endsWith('.zip') || !next.size || next.size > fileLimit) {
      toast.error('请选择一个不超过 ' + (fileLimit >= 1024 ** 2 ? fileLimit / 1024 ** 2 + ' MiB' : fileLimit / 1024 + ' KiB') + ' 的 ZIP 扩展包')
      return
    }
    stagedUpload.current = undefined
    setProgress(undefined)
    setFile(next)
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || transfer.current) return
    const controller = new AbortController()
    transfer.current = controller
    setSaving(true)
    try {
      const { signal } = controller
      let release
      if (uploadPackage) {
        release = await uploadPackage(file, version, description, signal)
      } else {
        const pending = stagedUpload.current ?? createRecord(file)
        stagedUpload.current = pending
        const record = pending.uploadId ? await getUpload(pending.uploadId, signal) : await initiateUpload(pending, signal)
        stagedUpload.current = { ...pending, uploadId: record.id }
        const upload = await uploadFileParts(file, record, signal, (bytes) => setProgress(Math.floor(bytes * 100 / file.size)))
        if (signal.aborted) return
        release = await browserApi.publish(upload.id, version, description)
      }
      if (signal.aborted) return
      toast.success('已发布' + extensionName + ' ' + release.version)
      onPublished(release)
    } catch (failure) {
      if (!controller.signal.aborted) toast.error(failure instanceof Error ? failure.message : '发布失败，请重试')
    } finally {
      transfer.current = null
      setSaving(false)
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !saving) close() }}>
      <SheetContent side='right' showCloseButton={!saving} className='gap-0 overflow-hidden sm:max-w-lg'>
        <SheetHeader className='shrink-0 border-b pe-12'>
          <SheetTitle>上传{extensionName}版本</SheetTitle>
          <SheetDescription>{packageDescription ?? (uploadPackage ? "上传配置端为当前版本打包的 ZIP 扩展。" : "上传包含 manifest.json 的 ZIP 压缩包。")}</SheetDescription>
        </SheetHeader>
        <ScrollArea className='min-h-0 flex-1 p-4' viewportClassName='p-1.5'>
          <form id={id} className='grid gap-5' onSubmit={publish}>
            <Field className='gap-2'>
              <FieldLabel htmlFor={id + '-version'}>版本号</FieldLabel>
              <Input id={id + '-version'} value={version} readOnly />
              <FieldDescription>{uploadPackage ? "请使用此版本号打包。" : "平台发布时自动分配版本，并同步 ZIP 内的扩展版本。"}</FieldDescription>
            </Field>
            <Field className='gap-2'>
              <FieldLabel htmlFor={id + '-file'}>{packageDescription ? "发布压缩包" : "扩展压缩包"}</FieldLabel>
              <Input ref={picker} id={id + '-file'} type='file' accept='.zip,application/zip' className='hidden'
                disabled={saving} onChange={(event) => { select(event.currentTarget.files); event.currentTarget.value = '' }} />
              <Empty className={cn('gap-3 border p-4 md:p-5', dragging && 'border-primary bg-accent')}
                onDragEnter={(event) => { event.preventDefault(); dragDepth.current++; if (!saving) setDragging(true) }}
                onDragLeave={(event) => { event.preventDefault(); if (--dragDepth.current <= 0) setDragging(false) }}
                onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = saving ? 'none' : 'copy' }}
                onDrop={(event) => {
                  event.preventDefault(); dragDepth.current = 0; setDragging(false)
                  if (!saving) select(event.dataTransfer.files)
                }}>
                <EmptyHeader>
                  <EmptyMedia variant='icon'>{file ? <FileArchive /> : <Upload />}</EmptyMedia>
                  <EmptyTitle className='max-w-full break-all text-sm'>{file?.name ?? '将 ZIP 压缩包拖到这里'}</EmptyTitle>
                </EmptyHeader>
                <div className='flex flex-wrap justify-center gap-2'>
                  <Button type='button' size='sm' variant='outline' disabled={saving} onClick={() => picker.current?.click()}>
                    {file ? '更换文件' : '选择文件'}
                  </Button>
                  {file && <Button type='button' size='icon-sm' variant='ghost' disabled={saving} aria-label='移除文件'
                    onClick={() => { setFile(null); stagedUpload.current = undefined; setProgress(undefined) }}><X /></Button>}
                </div>
                {saving && <p role='status' className='text-sm text-muted-foreground'>
                  {uploadPackage ? '正在上传并发布…' : progress === undefined ? '正在准备上传…' : progress < 100 ? '正在上传 ' + progress + '%' : '正在发布…'}
                </p>}
              </Empty>
            </Field>
            <Field className='gap-2'>
              <FieldLabel htmlFor={id + '-description'}>版本描述</FieldLabel>
              <Textarea id={id + '-description'} placeholder='选填' maxLength={2000} value={description}
                disabled={saving} onChange={(event) => setDescription(event.target.value)} />
            </Field>
          </form>
        </ScrollArea>
        <SheetFooter className='shrink-0 flex-row justify-end border-t'>
          <Button type='button' variant='outline' disabled={saving} onClick={close}>取消</Button>
          <Button type='submit' form={id} disabled={saving || !file}>{saving ? '正在发布…' : '发布版本'}</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

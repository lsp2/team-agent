import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { createRecord, getUpload, initiateUpload, MAX_UPLOAD_SIZE, uploadFileParts, type ResumeRecord } from '@/features/uploads/upload-api'
import { browserApi, type BrowserRelease } from './api'
import { ZipPackageField } from './zip-package-field'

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
  const stagedUpload = useRef<ResumeRecord | undefined>(undefined)
  const transfer = useRef<AbortController | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState<number>()

  useEffect(() => () => transfer.current?.abort(), [])

  function changeFile(next: File | null) {
    stagedUpload.current = undefined
    setProgress(undefined)
    setFile(next)
  }

  const uploadStatus = !saving ? undefined : uploadPackage ? '正在上传并发布…'
    : progress === undefined ? '正在准备上传…' : progress < 100 ? '正在上传 ' + progress + '%' : '正在发布…'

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
            <ZipPackageField file={file} fileLimit={fileLimit} onFileChange={changeFile} status={uploadStatus}
              label={packageDescription ? '发布压缩包' : '扩展压缩包'} />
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

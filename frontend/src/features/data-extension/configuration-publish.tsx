import { useState, type FormEvent } from 'react'
import { Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { FileInput } from '@/components/ui/file-input'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { formatTableDate } from '@/lib/table-date'
import { dataApi, type DataConfiguration } from './api'

export function DataConfigurationPublish({ configuration, onPublished }: {
  configuration: DataConfiguration
  onPublished: (configuration: DataConfiguration) => void
}) {
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState<File>()
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)

  function changeOpen(next: boolean) {
    if (saving) return
    setOpen(next)
    if (!next) {
      setFile(undefined)
      setDescription('')
    }
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !file) return
    setSaving(true)
    try {
      const result = await dataApi.publishConfiguration(file, description, configuration)
      changeOpen(false)
      onPublished(result)
      toast.success('已发布数据接口配置')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '配置发布失败')
    } finally { setSaving(false) }
  }

  return <Sheet open={open} onOpenChange={changeOpen}>
    <SheetTrigger asChild><Button size='sm' variant='outline'><Upload />发布配置</Button></SheetTrigger>
    <SheetContent className='gap-0 sm:max-w-lg' showCloseButton={!saving}>
      <SheetHeader className='border-b'>
        <SheetTitle>发布数据接口配置</SheetTitle>
        <SheetDescription>上传扩展下载的 JSON 文件，替换当前租户可供远程导入的配置。</SheetDescription>
      </SheetHeader>
      <ScrollArea className='min-h-0 flex-1 p-4' viewportClassName='p-1.5'>
        <form id='data-config-publication' className='grid gap-4' onSubmit={publish}>
          <Field>
            <FieldLabel htmlFor='data-config-file'>配置文件</FieldLabel>
            <FileInput id='data-config-file' required file={file} accept='.json,application/json' disabled={saving} onChange={(event) => {
              const selected = event.currentTarget.files?.[0]
              if (selected && (!selected.name.toLowerCase().endsWith('.json') || !selected.size || selected.size > 512 * 1024)) {
                event.currentTarget.value = ''
                setFile(undefined)
                toast.error('请选择一个不超过 512 KiB 的 JSON 文件')
              } else setFile(selected)
            }} />
          </Field>
          <Field>
            <FieldLabel htmlFor='data-config-description'>版本描述</FieldLabel>
            <Textarea id='data-config-description' value={description} maxLength={2000} disabled={saving} onChange={(event) => setDescription(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor='data-config-updated'>更新时间</FieldLabel>
            <Input id='data-config-updated' readOnly value={configuration.updated_at ? formatTableDate(configuration.updated_at) : '—'} />
            <FieldDescription>发布成功后自动记录。</FieldDescription>
          </Field>
        </form>
      </ScrollArea>
      <SheetFooter className='border-t'><div className='flex justify-end'>
        <Button type='submit' form='data-config-publication' disabled={saving || !file}>{saving ? '正在发布…' : '发布配置'}</Button>
      </div></SheetFooter>
    </SheetContent>
  </Sheet>
}

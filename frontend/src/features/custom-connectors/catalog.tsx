import { useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Package, Plus, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'

import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { BrowserConnectorCard } from '@/features/browser-extension/connector-card'
import { ZipPackageField } from '@/features/browser-extension/zip-package-field'
import type { InstalledConnector } from './use-bridge'
import { customConnectorApi, customConnectorsKey, type CustomConnector } from './api'

function useConnectorCatalog() {
  return useQuery({ queryKey: customConnectorsKey, queryFn: ({ signal }) => customConnectorApi.list(signal) })
}

function refreshConnectors(client: QueryClient) {
  void client.invalidateQueries({ queryKey: customConnectorsKey })
  void client.invalidateQueries({ queryKey: ['agent-local-connectors'] })
  void client.invalidateQueries({ queryKey: ['agents'] })
}

export function ConnectorCreateAction() {
  const catalog = useConnectorCatalog()
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  if (catalog.data?.can_manage !== true) return null

  return <>
    <Button size='sm' onClick={() => setOpen(true)}><Plus aria-hidden='true' />上传自定义扩展</Button>
    {open && <ReleaseForm current={null} close={() => setOpen(false)}
      saved={() => { setOpen(false); refreshConnectors(client) }} />}
  </>
}

export function ConnectorCatalog({ versions, children }: { versions: Record<string, InstalledConnector>; children: ReactNode }) {
  const catalog = useConnectorCatalog()
  const client = useQueryClient()
  const [release, setRelease] = useState<CustomConnector | null>(null)
  const [deleting, setDeleting] = useState<CustomConnector | null>(null)
  const [busy, setBusy] = useState(false)
  const canManage = catalog.data?.can_manage === true

  function refresh() {
    refreshConnectors(client)
  }

  async function remove() {
    if (!deleting || busy) return
    setBusy(true)
    try {
      await customConnectorApi.remove(deleting)
      setDeleting(null)
      refresh()
      toast.success('连接器已删除')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法删除连接器')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className='space-y-4' aria-label='连接器'>
      {catalog.isError && (
        <div className='flex justify-end'>
          <Button variant='outline' size='sm' onClick={() => void catalog.refetch()}>重新加载连接器</Button>
        </div>
      )}
      <div className='grid gap-3'>
        {children}
        {catalog.data?.items.map((item) => {
          const installed = versions[item.slug + ':' + item.build_id] ??
            Object.values(versions).find((version) => version.slug === item.slug)
          return <BrowserConnectorCard key={item.id} name={item.name} source='custom' icon={Package} description={item.description}
            release={{ version: item.version, can_publish: false, next_version: null, published_at: item.updated_at, description: '' }}
            installedVersion={installed?.version} failed={false}
            updateRequired={!!installed && installed.build_id !== item.build_id}
            tip='安装后在当前工作台启用扩展，再到智能体能力配置中勾选。'
            downloadUrl={customConnectorApi.download(item.slug)} onPublished={refresh}
            extraActions={canManage && <>
              <Button size='sm' variant='outline' onClick={() => setRelease(item)}><Upload />上传版本</Button>
              <Button size='icon-sm' variant='destructive' aria-label={'删除' + item.name} onClick={() => setDeleting(item)}><Trash2 /></Button>
            </>} />
        })}
      </div>
      {release && <ReleaseForm current={release}
        close={() => setRelease(null)} saved={() => { setRelease(null); refresh() }} />}
      <AlertDialog open={deleting !== null} onOpenChange={(open) => { if (!open && !busy) setDeleting(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除连接器</AlertDialogTitle>
            <AlertDialogDescription>删除「{deleting?.name}」后，当前租户的所有智能体和草稿将失去此连接器。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <Button variant='destructive' disabled={busy} onClick={() => void remove()}>删除</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

function ReleaseForm({ current, close, saved }: { current: CustomConnector | null; close: () => void; saved: () => void }) {
  const [busy, setBusy] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || busy) return
    const form = new FormData(event.currentTarget)
    form.set('package', file)
    if (current) form.set('target', current.slug)
    setBusy(true)
    try {
      await customConnectorApi.publish(form)
      toast.success('连接器已发布')
      saved()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '发布连接器失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) close() }}>
      <SheetContent side='right' showCloseButton={!busy} className='gap-0 overflow-hidden sm:max-w-lg'>
        <SheetHeader className='shrink-0 border-b pe-12'>
          <SheetTitle>{current ? '上传连接器版本' : '上传自定义扩展'}</SheetTitle>
          <SheetDescription>上传符合连接器协议的 ZIP，最大 4 MB。版本号须与安装包一致。</SheetDescription>
        </SheetHeader>
        <ScrollArea className='min-h-0 flex-1 p-4' viewportClassName='p-1.5'>
          <form id='custom-connector-form' onSubmit={submit} className='grid gap-5'>
            <Field><FieldLabel htmlFor='connector-name'>名称 <span className='text-destructive'>*</span></FieldLabel>
              <Input id='connector-name' name='name' defaultValue={current?.name} maxLength={128} required /></Field>
            <Field><FieldLabel htmlFor='connector-version'>版本号 <span className='text-destructive'>*</span></FieldLabel>
              <Input id='connector-version' name='version' placeholder='1.0.0' maxLength={14} required /></Field>
            <ZipPackageField file={file} fileLimit={4 * 1024 ** 2} onFileChange={setFile}
              status={busy ? '正在上传并发布…' : undefined} />
            <Field><FieldLabel htmlFor='connector-description'>描述</FieldLabel>
              <Textarea id='connector-description' name='description' defaultValue={current?.description} maxLength={600} /></Field>
          </form>
        </ScrollArea>
        <SheetFooter className='shrink-0 flex-row justify-end border-t'>
          <Button type='submit' form='custom-connector-form' disabled={busy || !file}>{busy ? '发布中…' : '发布'}</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

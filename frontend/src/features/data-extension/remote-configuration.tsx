import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import type { Catalog } from './catalog'
import { InlineFeedback, errorText, type Feedback } from './editor-controls'
import { workbenchCatalog, type RemoteCatalog } from './studio-api'

export function RemoteConfiguration({ catalog, scopeKey, onImported }: {
  catalog: Catalog
  scopeKey?: string
  onImported: (catalog: Catalog) => void
}) {
  const [open, setOpen] = useState(false)
  const [remote, setRemote] = useState<RemoteCatalog>()
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()

  async function load() {
    setOpen(true)
    setBusy(true)
    setRemote(undefined)
    setFeedback(undefined)
    try { setRemote(await workbenchCatalog(scopeKey)) }
    catch (error) { setFeedback({ error: true, message: errorText(error) }) }
    finally { setBusy(false) }
  }

  async function apply(publish: boolean) {
    if (busy || !remote || (!publish && !remote.catalog)) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const result = await workbenchCatalog(scopeKey, { revision: remote.revision, ...(publish ? { catalog } : {}) })
      if (publish) {
        setRemote(result)
        setFeedback({ message: '已发布工具配置，租户成员可以直接导入。' })
      } else if (result.catalog) {
        onImported(result.catalog)
        setOpen(false)
      }
    } catch (error) { setFeedback({ error: true, message: errorText(error) }) }
    finally { setBusy(false) }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next) }}>
      <DialogTrigger asChild><Button variant='outline' disabled={busy} onClick={() => void load()}>远程导入配置</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>远程工具配置</DialogTitle>
          <DialogDescription>导入会替换当前工作台账号的本机平台和工具配置。</DialogDescription>
        </DialogHeader>
        {busy && !remote && <p role='status' className='text-sm text-muted-foreground'>正在读取工作台配置…</p>}
        {remote && <div className='space-y-2 text-sm'>
          <p>{remote.catalog ? `远程配置包含 ${remote.catalog.platforms.length} 个平台和 ${remote.catalog.tools.length} 个工具。` : '当前租户尚未发布工具配置。'}</p>
          {remote.canPublish && <p className='text-muted-foreground'>发布本机配置会替换当前租户的远程目录，成员可重新导入。</p>}
        </div>}
        <InlineFeedback feedback={feedback} />
        {remote && <DialogFooter>
          <DialogClose asChild><Button variant='outline' disabled={busy}>取消</Button></DialogClose>
          {remote.canPublish && <Button variant='outline' disabled={busy} onClick={() => void apply(true)}>发布本机配置</Button>}
          <Button disabled={busy || !remote.catalog} onClick={() => void apply(false)}>确认导入</Button>
        </DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}

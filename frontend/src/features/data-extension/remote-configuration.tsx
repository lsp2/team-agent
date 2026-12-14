import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { formatTableDate } from '@/lib/table-date'
import type { Catalog } from './catalog'
import { InlineFeedback, errorText, type Feedback } from './editor-controls'
import { workbenchCatalog, type RemoteCatalog } from './studio-api'

export function RemoteConfiguration({ scopeKey, onImported }: {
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

  async function apply() {
    if (busy || !remote || !remote.catalog) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const result = await workbenchCatalog(scopeKey, { revision: remote.revision })
      if (result.catalog) {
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
          {remote.description && <p className='whitespace-pre-wrap break-words'>{remote.description}</p>}
          {remote.updatedAt && <p className='text-muted-foreground'>更新于 {formatTableDate(remote.updatedAt)}</p>}
        </div>}
        <InlineFeedback feedback={feedback} />
        {remote && <DialogFooter>
          <DialogClose asChild><Button variant='outline' disabled={busy}>取消</Button></DialogClose>
          <Button disabled={busy || !remote.catalog} onClick={() => void apply()}>确认导入</Button>
        </DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}

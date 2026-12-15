import { Download, Upload, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatTableDate } from '@/lib/table-date'
import type { BrowserRelease } from './api'
import { BrowserReleaseDrawer } from './release-drawer'

export function BrowserConnectorCard({
  name, icon: Icon, description, tip, release, installedVersion, updateRequired,
  failed, downloadUrl, downloads, onPublished, uploadPackage, fileLimit, extraActions, extraDetails, packageDescription, statusText, showPublishedDate = true, connecting = false, compareVersion = true,
}: {
  name: string
  icon: LucideIcon
  description: string
  tip: string
  release?: BrowserRelease
  installedVersion?: string
  updateRequired: boolean
  failed: boolean
  showPublishedDate?: boolean
  compareVersion?: boolean
  connecting?: boolean
  downloadUrl?: string
  downloads?: { href: string; label: string; available: boolean }[]
  packageDescription?: string
  statusText?: string
  onPublished: (release: BrowserRelease) => void
  uploadPackage?: (file: File, version: string, description: string, signal: AbortSignal) => Promise<BrowserRelease>
  fileLimit?: number
  extraActions?: ReactNode
  extraDetails?: ReactNode
}) {
  const [uploading, setUploading] = useState(false)
  const update = !!installedVersion && (updateRequired || compareVersion && !!release && installedVersion !== release.version)
  const status = connecting ? '连接中' : update ? '待更新' : statusText ?? (installedVersion ? '已连接' : '未连接')
  const actions = downloads ?? (downloadUrl ? [{ href: downloadUrl, label: '下载最新版', available: !!release }] : [])
  return (
    <Card>
      <CardHeader>
        <CardTitle className='flex min-w-0 items-center gap-2'>
          <Icon className='size-4 shrink-0' aria-hidden='true' />
          <span className='truncate' title={name}>{name}</span>
          <Badge variant={status === '已连接' ? 'default' : 'outline'} role='status'>{status}</Badge>
        </CardTitle>
        <CardAction className='row-span-1 flex max-w-[55vw] flex-nowrap items-center gap-2 overflow-x-auto whitespace-nowrap md:max-w-none md:overflow-visible'>
          {actions.map(({ href, label, available }) => available
            ? <Button key={href} asChild size='sm' variant='outline'><a href={href}><Download />{label}</a></Button>
            : <Button key={href} disabled size='sm' variant='outline'><Download />{label}</Button>)}
          {extraActions}
          {release?.can_publish && <Button size='sm' disabled={!release.next_version} onClick={() => setUploading(true)}>
            <Upload />上传版本
          </Button>}
        </CardAction>
        <CardDescription className='col-span-full'>
          {description}
          {release?.description && <span className='whitespace-pre-wrap break-words'> {release.description}</span>}
        </CardDescription>
        <div className='col-span-full flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-muted-foreground'>
          <span>最新版本 {release?.version ?? '—'}</span>
          <span>当前版本 {installedVersion ?? '—'}</span>
          {showPublishedDate && release?.published_at && <span>更新时间 {formatTableDate(release.published_at)}</span>}
          {extraDetails}
        </div>
        <p className='col-span-full text-xs text-muted-foreground'>
          {failed ? '版本信息加载失败，请刷新。' : update && !downloads ? '请下载最新版并在 Chrome 扩展管理中重新加载。' : tip}
        </p>
      </CardHeader>
      {uploading && release?.next_version && (
        <BrowserReleaseDrawer version={release.next_version} close={() => setUploading(false)} extensionName={name}
          fileLimit={fileLimit} uploadPackage={uploadPackage} packageDescription={packageDescription} onPublished={(next) => { setUploading(false); onPublished(next) }} />
      )}
    </Card>
  )
}

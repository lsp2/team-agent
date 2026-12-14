import { Download, Upload, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardTitle } from '@/components/ui/card'
import { formatTableDate } from '@/lib/table-date'
import type { BrowserRelease } from './api'
import { BrowserReleaseDrawer } from './release-drawer'

export function BrowserConnectorCard({
  name, icon: Icon, description, tip, release, installedVersion, updateRequired,
  failed, downloadUrl, onPublished, uploadPackage, fileLimit, extraActions, extraDetails, showPublishedDate = true, connecting = false, compareVersion = true,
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
  downloadUrl: string
  onPublished: (release: BrowserRelease) => void
  uploadPackage?: (file: File, version: string, description: string, signal: AbortSignal) => Promise<BrowserRelease>
  fileLimit?: number
  extraActions?: ReactNode
  extraDetails?: ReactNode
}) {
  const [uploading, setUploading] = useState(false)
  const update = !!installedVersion && (updateRequired || compareVersion && !!release && installedVersion !== release.version)
  const status = connecting ? '连接中' : update ? '待更新' : installedVersion ? '已连接' : '未连接'
  return (
    <Card>
      <CardContent>
        <div className='grid items-center gap-x-6 gap-y-3 md:grid-cols-[minmax(12rem,1fr)_minmax(14rem,1.25fr)_auto]'>
          <div className='flex min-w-0 items-start gap-3'>
            <Icon className='mt-0.5 size-5 shrink-0' aria-hidden='true' />
            <div className='min-w-0 space-y-1'>
              <div className='flex flex-wrap items-center gap-2'>
                <CardTitle>{name}</CardTitle>
                <Badge variant={status === '已连接' ? 'default' : 'outline'} role='status'>{status}</Badge>
              </div>
              <CardDescription>{description}</CardDescription>
            </div>
          </div>
          <div className='min-w-0 space-y-1 text-sm'>
            <div className='flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground'>
              <span>最新版本 {release?.version ?? '—'}</span>
              <span>当前版本 {installedVersion ?? '—'}</span>
              {showPublishedDate && release?.published_at && <span>{formatTableDate(release.published_at)}</span>}
            </div>
            {extraDetails}
            {release?.description && <p className='whitespace-pre-wrap break-words'>{release.description}</p>}
            <p className='text-xs text-muted-foreground'>
              {failed ? '版本信息加载失败，请刷新。' : update ? '请下载最新版并在 Chrome 扩展管理中重新加载。' : tip}
            </p>
          </div>
          <div className='flex flex-wrap gap-2 md:justify-end'>
            {release ? <Button asChild size='sm' variant='outline'><a href={downloadUrl}><Download />下载最新版</a></Button>
              : <Button disabled size='sm' variant='outline'><Download />下载最新版</Button>}
            {extraActions}
            {release?.can_publish && <Button size='sm' disabled={!release.next_version} onClick={() => setUploading(true)}><Upload />上传版本</Button>}
          </div>
        </div>
      </CardContent>
      {uploading && release?.next_version && (
        <BrowserReleaseDrawer version={release.next_version} close={() => setUploading(false)} extensionName={name}
          fileLimit={fileLimit} uploadPackage={uploadPackage} onPublished={(next) => { setUploading(false); onPublished(next) }} />
      )}
    </Card>
  )
}

import { Upload, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatTableDate } from '@/lib/table-date'
import type { BrowserRelease } from './api'
import { BrowserReleaseDrawer } from './release-drawer'

export function BrowserConnectorCard({
  name, source, icon: Icon, description, tip, release, installedVersion, updateRequired,
  failed, downloadUrl, canDownload = true, updateTip, onPublished, uploadPackage, fileLimit, extraActions, extraDetails, packageDescription, statusText, showPublishedDate = true, connecting = false, compareVersion = true,
}: {
  name: string
  source: 'builtin' | 'custom'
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
  canDownload?: boolean
  updateTip?: string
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
  const latestVersion = '最新版本 ' + (release?.version ?? '—')
  return (
    <Card>
      <CardHeader>
        <CardTitle className='flex min-w-0 items-center gap-2'>
          <Icon className='size-4 shrink-0' aria-hidden='true' />
          <span className='truncate' title={name}>{name}</span>
          <Badge variant={source === 'builtin' ? 'default' : 'outline'}>{source === 'builtin' ? '内置' : '自定义'}</Badge>
          <Badge variant={status === '已连接' ? 'default' : 'outline'} role='status'>{status}</Badge>
        </CardTitle>
        {(extraActions || release?.can_publish) && (
          <CardAction className='row-span-1 flex flex-nowrap items-center gap-2 whitespace-nowrap'>
            {extraActions}
            {release?.can_publish && <Button size='sm' disabled={!release.next_version} onClick={() => setUploading(true)}>
              <Upload />上传版本
            </Button>}
          </CardAction>
        )}
        <CardDescription className='col-span-full'>
          {description}
          {release?.description && <span className='whitespace-pre-wrap break-words'> {release.description}</span>}
        </CardDescription>
        <div className='col-span-full flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-muted-foreground'>
          <span className='inline-flex gap-1'>
            下载
            {release && canDownload
              ? <a href={downloadUrl} className='text-primary underline underline-offset-4'>{latestVersion}</a>
              : <span>{latestVersion}</span>}
          </span>
          <span>当前版本 {installedVersion ?? '—'}</span>
          {showPublishedDate && release?.published_at && <span>更新时间 {formatTableDate(release.published_at)}</span>}
          {extraDetails}
        </div>
        <p className='col-span-full text-xs text-muted-foreground'>
          {failed ? '版本信息加载失败，请刷新。' : update ? updateTip ?? '请下载最新版并在 Chrome 扩展管理中重新加载。' : tip}
        </p>
      </CardHeader>
      {uploading && release?.next_version && (
        <BrowserReleaseDrawer version={release.next_version} close={() => setUploading(false)} extensionName={name}
          fileLimit={fileLimit} uploadPackage={uploadPackage} packageDescription={packageDescription} onPublished={(next) => { setUploading(false); onPublished(next) }} />
      )}
    </Card>
  )
}

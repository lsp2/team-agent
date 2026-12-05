import { Blocks, Download, Upload } from 'lucide-react'
import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { formatTableDate } from '@/lib/table-date'
import { downloadUrl, type BrowserConnection, type BrowserRelease } from './api'
import { BrowserReleaseDrawer } from './release-drawer'

export function BrowserConnectorCard({ release, connection, checking, failed, onPublished }: {
  release?: BrowserRelease
  connection?: BrowserConnection | null
  checking: boolean
  failed: boolean
  onPublished: (release: BrowserRelease) => void
}) {
  const [uploading, setUploading] = useState(false)
  const status = checking ? '正在连接' : connection?.taskWindows ? '已连接' : connection ? '待更新' : '未连接'
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <span className='flex items-center gap-2'><Blocks className='size-4 shrink-0 text-primary' aria-hidden='true' />浏览器扩展</span>
        </CardTitle>
        <CardAction>
          <Badge variant='outline'>{status}</Badge>
        </CardAction>
      </CardHeader>
      <CardContent>
        <div className='space-y-2 text-sm'>
          {(release || connection) && (
            <div className='flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground'>
              {release && <span>最新版本 {release.version}</span>}
              {connection && <span>当前版本 {connection.version}</span>}
            </div>
          )}
          {failed && <p className='text-sm text-muted-foreground'>版本信息加载失败，请刷新。</p>}
          {release?.description && <p className='whitespace-pre-wrap break-words'>{release.description}</p>}
          {release?.published_at && <p className='text-xs text-muted-foreground'>{formatTableDate(release.published_at)}</p>}
          {!connection && <p className='text-xs text-muted-foreground'>解压后在 Chrome 扩展管理中加载并允许网站访问，再通过扩展工具栏连接工作台。</p>}
          {connection && (!connection.taskWindows || (release && connection.version !== release.version)) && (
            <p className='text-xs text-muted-foreground'>请下载最新版并在 Chrome 扩展管理中重新加载。</p>
          )}
        </div>
      </CardContent>
      <CardFooter>
        <div className='flex flex-wrap gap-2'>
          {release ? <Button asChild size='sm' variant='outline'><a href={downloadUrl}><Download />下载最新版</a></Button>
            : <Button disabled size='sm' variant='outline'><Download />下载最新版</Button>}
          {release?.can_publish && <Button size='sm' disabled={!release.next_version} onClick={() => setUploading(true)}><Upload />上传版本</Button>}
        </div>
      </CardFooter>
      {uploading && release?.next_version && (
        <BrowserReleaseDrawer version={release.next_version} close={() => setUploading(false)}
          onPublished={(next) => { setUploading(false); onPublished(next) }} />
      )}
    </Card>
  )
}

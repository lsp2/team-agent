import { Blocks, Database, FolderOpen, RefreshCw } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { BrowserConnectorCard } from '@/features/browser-extension/connector-card'
import { browserApi, downloadUrl, releaseKey } from '@/features/browser-extension/api'
import { useBrowserStatus } from '@/features/browser-extension/use-browser-status'
import { dataApi, dataDownloadUrl, dataKey, useDataConnection, useDataConnectionProgress } from '@/features/data-extension/api'

import { DataConfigurationPublish } from '@/features/data-extension/configuration-publish'
import { formatTableDate } from '@/lib/table-date'

import { Badge } from '@/components/ui/badge'
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { localFileExtensionRequest, type LocalFileStatus } from '@/features/local-files/extension'

export function ConnectorsPage({ localStatus }: { localStatus: LocalFileStatus | null }) {
  const client = useQueryClient()
  const browser = useQuery({ queryKey: releaseKey, queryFn: ({ signal }) => browserApi.release(signal) })
  const browserStatus = useBrowserStatus()
  const data = useQuery({ queryKey: dataKey, queryFn: ({ signal }) => dataApi.release(signal) })
  const dataStatus = useDataConnection()
  const dataConnecting = useDataConnectionProgress()
  const localRelease = useQuery({
    queryKey: ['connectors', 'local-files'],
    queryFn: async ({ signal }): Promise<{ available: boolean; version: string }> => {
      const response = await fetch('/api/v1/connectors/local-files', { signal })
      if (!response.ok) throw new Error('无法获取安装包')
      return response.json()
    },
  })
  const refreshing = browser.isFetching || data.isFetching || localRelease.isFetching

  return (
    <div className='space-y-3'>
      <div className='flex justify-end'>
        <Button size='sm' variant='outline' disabled={refreshing}
          onClick={() => {
            void client.invalidateQueries({ queryKey: ['connectors'] })
            void localFileExtensionRequest('status').catch(() => undefined)
          }}>
          <RefreshCw className={refreshing ? 'animate-spin' : undefined} />刷新
        </Button>
      </div>
      <div className='grid gap-3'>
        <BrowserConnectorCard name='浏览器操作扩展' icon={Blocks}
          description='在 Chrome 任务窗口中打开网页、读取页面、点击和填写表单。'
          tip='加载后在工作台页启用扩展，再到智能体能力配置中勾选。登录或验证码可在 Chrome 中处理。'
          release={browser.data} installedVersion={browserStatus.data?.version}
          updateRequired={!!browserStatus.data && (!browserStatus.data.taskWindows || !browserStatus.data.verifiedJobs)}
          failed={browser.isError}
          downloadUrl={downloadUrl}
          onPublished={(next) => client.setQueryData(releaseKey, next)} />
        <BrowserConnectorCard name='数据接口扩展' icon={Database}
          description='通过已配置的业务接口查询资产、订单或库存等结构化数据。'
          tip='加载后在工作台页启用扩展，在工具配置中接入业务平台，再到智能体能力配置中勾选。'
          release={data.data} installedVersion={dataStatus.data?.version}
          showPublishedDate={false} connecting={dataConnecting}
          compareVersion={!dataStatus.data?.packageRevision}
          updateRequired={!!dataStatus.data && (!dataStatus.data.fingerprint || !!data.data && (
            dataStatus.data.packageRevision && data.data.package_revision
              ? dataStatus.data.packageRevision !== data.data.package_revision
              : dataStatus.data.fingerprint !== data.data.fingerprint
          ))}
          failed={data.isError}
          extraDetails={data.data?.configuration?.updated_at && <p className='text-xs text-muted-foreground'>
            配置更新于 {formatTableDate(data.data.configuration.updated_at)}
          </p>}
          extraActions={data.data?.configuration?.can_publish && <DataConfigurationPublish configuration={data.data.configuration}
            onPublished={(configuration) => {
              client.setQueryData(dataKey, { ...data.data, configuration })
              void client.invalidateQueries({ queryKey: dataKey })
            }} />}
          downloadUrl={dataDownloadUrl} uploadPackage={dataApi.publish} fileLimit={768 * 1024}
          onPublished={() => {
            void client.invalidateQueries({ queryKey: dataKey })
            void client.invalidateQueries({ queryKey: ['agent-local-connectors'] })
          }} />
        <Card>
          <CardHeader>
            <CardTitle className='flex items-center gap-2'>
              <FolderOpen className='size-4' />本地文件连接器
              <Badge variant={localStatus?.connected ? 'default' : 'outline'}>
                {localStatus?.connected ? '已连接' : localStatus?.clientInstalled ? '待授权目录' : '未连接'}
              </Badge>
            </CardTitle>
            <CardDescription>
              在 Win7 上授权多个目录，供智能体处理本机文件和 Office 文档。安装客户端并加载扩展后，在工作台页启用扩展。
              {localRelease.data && <span className='block'>版本 {localRelease.data.version}</span>}
            </CardDescription>
            <CardAction>
              {localRelease.data?.available
                ? <Button asChild size='sm' variant='outline'><a href='/api/v1/connectors/local-files/download'>下载安装包</a></Button>
                : <Button size='sm' variant='outline' disabled>安装包暂不可用</Button>}
            </CardAction>
          </CardHeader>
        </Card>
      </div>
    </div>
  )
}

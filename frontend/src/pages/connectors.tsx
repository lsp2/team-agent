import { Blocks, Database, FileCode2, RefreshCw } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { BrowserConnectorCard } from '@/features/browser-extension/connector-card'
import { browserApi, downloadUrl, releaseKey } from '@/features/browser-extension/api'
import { useBrowserStatus } from '@/features/browser-extension/use-browser-status'
import { dataApi, dataDownloadUrl, dataKey, useDataConnection, useDataConnectionProgress } from '@/features/data-extension/api'

import { DataConfigurationPublish } from '@/features/data-extension/configuration-publish'
import { formatTableDate } from '@/lib/table-date'
import { scriptApi, scriptDownloadUrl, scriptReleaseKey, useScriptConnection } from '@/features/browser-scripts/api'

export function ConnectorsPage() {
  const client = useQueryClient()
  const browser = useQuery({ queryKey: releaseKey, queryFn: ({ signal }) => browserApi.release(signal) })
  const browserStatus = useBrowserStatus()
  const data = useQuery({ queryKey: dataKey, queryFn: ({ signal }) => dataApi.release(signal) })
  const dataStatus = useDataConnection()
  const dataConnecting = useDataConnectionProgress()
  const script = useQuery({ queryKey: scriptReleaseKey, queryFn: ({ signal }) => scriptApi.release(signal) })
  const scriptStatus = useScriptConnection()
  const refreshing = browser.isFetching || data.isFetching || script.isFetching

  return (
    <div className='space-y-3'>
      <div className='flex justify-end'>
        <Button size='sm' variant='outline' disabled={refreshing}
          onClick={() => void client.invalidateQueries({ queryKey: ['connectors'] })}>
          <RefreshCw className={refreshing ? 'animate-spin' : undefined} />刷新
        </Button>
      </div>
      <div className='grid gap-3'>
        <BrowserConnectorCard name='浏览器操作扩展' icon={Blocks}
          description='通过当前 Chrome 操作任务网页。'
          tip='将下载的 ZIP 拖入 Chrome 扩展管理页，再连接工作台。'
          release={browser.data} installedVersion={browserStatus.data?.version}
          updateRequired={!!browserStatus.data && (!browserStatus.data.taskWindows || !browserStatus.data.verifiedJobs)}
          failed={browser.isError}
          downloadUrl={downloadUrl}
          onPublished={(next) => client.setQueryData(releaseKey, next)} />
        <BrowserConnectorCard name='数据接口扩展' icon={Database}
          description='使用 Chrome 的登录状态查询已发布的业务接口。'
          tip='将下载的 ZIP 拖入 Chrome 扩展管理页，再通过扩展菜单在当前页启用。'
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
        <BrowserConnectorCard name='浏览器远程执行扩展' icon={FileCode2}
          description='编写、生成和测试独立脚本工具，供智能体读取授权业务页面。'
          tip='加载扩展并在工作台启用，再从扩展菜单打开工具配置。'
          release={script.data} installedVersion={scriptStatus.data?.version}
          compareVersion={false} updateRequired={!!script.data && !!scriptStatus.data &&
            scriptStatus.data.packageRevision !== script.data.package_revision} showPublishedDate={false}
          failed={script.isError} downloadUrl={scriptDownloadUrl} uploadPackage={scriptApi.publish} fileLimit={768 * 1024}
          onPublished={() => {
            void client.invalidateQueries({ queryKey: scriptReleaseKey })
            void client.invalidateQueries({ queryKey: ['agent-local-connectors'] })
          }} />
      </div>
    </div>
  )
}

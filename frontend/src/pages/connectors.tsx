import { KeyRound, Monitor, Network, RefreshCw } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ModuleTabs } from '@/components/module-tabs'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { BrowserConnectorCard } from '@/features/browser-extension/connector-card'
import { browserApi, releaseKey } from '@/features/browser-extension/api'
import { useBrowserStatus } from '@/features/browser-extension/use-browser-status'
import type { ConnectorStatus } from '@/state/queries'

const local = [
  { id: 'desktop', name: '桌面客户端', icon: Monitor, desc: '通过桌面客户端连接企业数据源。' },
]

const remote = [
  { id: 'remote', name: '远程连接', icon: Network, desc: '连接部署在内网的企业服务。' },
  { id: 'oauth', name: 'OAuth 授权', icon: KeyRound, desc: '通过用户授权连接第三方平台。' },
]

export function ConnectorsPage({ plugin }: { plugin: ConnectorStatus }) {
  const [selected, setSelected] = useState('本地化插件')
  const client = useQueryClient()
  const release = useQuery({ queryKey: releaseKey, queryFn: ({ signal }) => browserApi.release(signal) })
  const localStatus = useBrowserStatus()
  const refreshing = release.isFetching || localStatus.isFetching
  const items =
    selected === '本地化插件' ? local.filter((item) => plugin.providers.includes(item.id)) : remote

  return (
    <div className='flex min-w-0 flex-col'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <ModuleTabs labels={['本地化插件', '远程与授权']} value={selected} onChange={setSelected} />
        <Button size='sm' variant='outline' disabled={refreshing}
          onClick={() => void client.invalidateQueries({ queryKey: ['connectors'] })}>
          <RefreshCw className={refreshing ? 'animate-spin' : undefined} />刷新
        </Button>
      </div>
      <div className='grid gap-3 pt-4 sm:grid-cols-2 lg:grid-cols-3'>
        {selected === '本地化插件' && plugin.providers.includes('browser-extension') && (
          <BrowserConnectorCard release={release.data} connection={localStatus.data} checking={localStatus.isPending}
            failed={release.isError} onPublished={(next) => client.setQueryData(releaseKey, next)} />
        )}
        {items.map((item) => (
          <article key={item.id} className='rounded-lg border p-4'>
            <div className='flex items-center justify-between'>
              <item.icon className='size-5 text-primary' aria-hidden='true' />
              <Badge variant='secondary'>
                {selected === '本地化插件' ? (plugin.enabled ? '已启用' : '未接入') : '待接入'}
              </Badge>
            </div>
            <h2 className='mt-3 text-sm font-semibold'>{item.name}</h2>
            <p className='mt-1 text-xs text-muted-foreground'>{item.desc}</p>
          </article>
        ))}
      </div>
    </div>
  )
}
